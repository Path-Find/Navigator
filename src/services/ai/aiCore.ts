import { dataClient } from "../../lib/data-client";
import { authClient } from "../../lib/auth-client";
import { getUserFriendlyError, getRetryMessage } from "../../utils/errorMessages";
import { API_CONFIG } from "../../constants";
import { getInterviewId } from "./interviewSession";

export type RetryProgressCallback = (message: string, attempt: number, maxAttempts: number) => void;

export interface ModelParams {
    task: 'extraction' | 'analysis' | 'interview' | 'modeling' | 'generation';
    generationConfig?: {
        temperature?: number;
        maxOutputTokens?: number;
        responseMimeType?: string;
        responseSchema?: Record<string, unknown>;
    };
    model?: string;
    /** Feature tag for server-side tier gating (e.g. 'cover_letter', 'resume_tailor', 'gap_analysis', 'roadmap', 'role_model') */
    feature?: string;
}

export interface EmbeddingParams {
    task: 'embedding';
    feature?: string;
}

export const getModel = async (params: ModelParams & { signal?: AbortSignal }) => {
    return {
        generateContent: async (payload: { contents: { role: string; parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] }[]; generationConfig?: Record<string, unknown> }) => {
            const { generationConfig: payloadGenerationConfig, ...contentsOnly } = payload;
            const { data: { session } } = await authClient.getSession();
            if (!session) {
                console.error("AI Proxy call failed: No active session found.");
                throw new Error("Proxy Error: Authentication required. Please sign in again.");
            }

            const fnResponse = await fetch('/api/gemini-proxy', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({
                    payload: contentsOnly,
                    task: params.task,
                    generationConfig: payloadGenerationConfig ?? params.generationConfig,
                    feature: params.feature,
                    ...(params.task === 'interview' ? { interviewId: getInterviewId() } : {}),
                }),
                signal: params.signal,
            });

            const responseBody = await fnResponse.json().catch(() => ({}));
            const data = fnResponse.ok ? responseBody : null;
            const error = fnResponse.ok ? null : { message: `${fnResponse.status} ${fnResponse.statusText}`, status: fnResponse.status, context: responseBody };

            if (error) {
                const errObj = error as any;
                const statusCode = errObj.status;
                const details = errObj.context ? JSON.stringify(errObj.context) : '';
throw new Error(`Proxy Error: ${statusCode ?? ''} ${errObj.message}${details ? ` - ${details}` : ''}`);
            }
            if (data?.error) {
                if (data.error === 'upgrade_required') throw new Error(`upgrade_required: ${data.message}`);
                throw new Error(`AI Error: ${data.error}`);
            }
            if (data?.text == null) throw new Error('AI Error: empty response from proxy');

            return {
                response: {
                    text: () => data.text as string,
                    usageMetadata: data.usage
                }
            };
        }
    };
};

export const getEmbeddingModel = async (params: EmbeddingParams) => {
    return {
        embedContent: async (text: string) => {
            const { data: { session } } = await authClient.getSession();
            if (!session) throw new Error("Proxy Error: Authentication required. Please sign in again.");

            const fnResponse = await fetch('/api/gemini-proxy', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({
                    payload: { content: { parts: [{ text }] } },
                    task: 'embedding',
                    feature: params.feature
                }),
            });

            const data = await fnResponse.json().catch(() => ({}));
            if (!fnResponse.ok) throw new Error(`Proxy Error: ${fnResponse.status} ${fnResponse.statusText}`);
            if (data?.error) throw new Error(`AI Error: ${data.error}`);
            if (!data?.embedding) throw new Error('AI Error: no embedding returned');

            return data.embedding as number[];
        }
    };
};

export const logToSupabase = async (params: {
    event_type: string;
    model_name: string;
    prompt_text: string;
    response_text?: string;
    latency_ms?: number;
    status: 'success' | 'error';
    error_message?: string;
    metadata?: Record<string, unknown>;
    job_id?: string;
}) => {
    const redactContent = (text?: string) => {
        if (!text) return text;
        return text
            .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[EMAIL_REDACTED]")
            .replace(/(\+?\d{1,2}\s?)?(\(?\d{3}\)?[\s.-]?)?\d{3}[\s.-]?\d{4}/g, "[PHONE_REDACTED]");
    };

    try {
        const { data: { session } } = await authClient.getSession();
        const userId = session?.user?.id;

        const { error } = await dataClient.from('logs').insert({
            user_id: userId,
            event_type: params.event_type,
            model_name: params.model_name,
            prompt_text: redactContent(params.prompt_text),
            response_text: redactContent(params.response_text),
            latency_ms: params.latency_ms,
            status: params.status,
            error_message: params.error_message,
            // `logs` has no job_id column.
            metadata: { ...params.metadata, ...(params.job_id ? { job_id: params.job_id } : {}) }
        });
        if (error) throw error;

        // Token usage is now tracked centrally in the Edge Function for proxy calls.
        // We only log it to the logs table here for visibility.

    } catch (err) {
        console.error("Failed to write log to Supabase:", err);
    }
};

export const callWithRetry = async <T>(
    fn: (executionMetadata: Record<string, unknown>) => Promise<T>,
    context: { event_type: string; prompt: string; model: string; metadata?: Record<string, unknown>; job_id?: string },
    retries: number = API_CONFIG.MAX_RETRIES,
    initialDelay = API_CONFIG.INITIAL_RETRY_DELAY_MS,
    onProgress?: RetryProgressCallback,
    abortSignal?: AbortSignal
): Promise<T> => {
    let currentDelay = initialDelay;
    const startTime = Date.now();
    const promptMetrics = {
        prompt_chars: context.prompt.length,
        prompt_approx_tokens: Math.ceil(context.prompt.length / 4),
    };

    for (let i = 0; i < retries; i++) {
        if (abortSignal?.aborted) throw new Error("AbortError");

        const executionMetadata: Record<string, unknown> = {};
        try {
            const result = await fn(executionMetadata);
            const latency = Date.now() - startTime;
            logToSupabase({
                event_type: context.event_type,
                model_name: context.model,
                prompt_text: context.prompt,
                response_text: typeof result === 'string' ? result : JSON.stringify(result),
                latency_ms: latency,
                status: 'success',
                metadata: { ...context.metadata, ...promptMetrics, ...executionMetadata },
                job_id: context.job_id
            });
            return result;
        } catch (error: unknown) {
            const err = error as Error;
            // Log the full error to console for debugging "Connection issue"
            console.error("AI Service Error:", err);
            const errorMessage = err.message || '';
            const isDailyQuota = errorMessage.includes("PerDay");
            // The user's own plan limit, from the proxy. It also arrives as a 429, but waiting won't help.
            const isPlanLimit = /"reason":"(\w+_limit(_reached)?|email_unverified)"/.test(errorMessage);

            if (isDailyQuota) {
                logToSupabase({
                    event_type: context.event_type,
                    model_name: context.model,
                    prompt_text: context.prompt,
                    status: 'error',
                    error_message: errorMessage,
                    latency_ms: Date.now() - startTime,
                    job_id: context.job_id
                });
                throw new Error(getUserFriendlyError("DAILY_QUOTA_EXCEEDED"), { cause: error });
            }

            const isQuotaError = !isPlanLimit && (
                errorMessage.includes("429") ||
                errorMessage.includes("Quota") ||
                errorMessage.includes("quota") ||
                errorMessage.includes("High traffic")
            );

            if (isQuotaError && i < retries - 1) {
                const delaySeconds = currentDelay / 1000;
                const retryMsg = getRetryMessage(i + 1, retries, delaySeconds);
                if (onProgress) onProgress(retryMsg, i + 1, retries);

                await new Promise((resolve, reject) => {
                    const timeout = setTimeout(resolve, currentDelay);
                    abortSignal?.addEventListener('abort', () => {
                        clearTimeout(timeout);
                        reject(new Error("AbortError"));
                    }, { once: true });
                });

                currentDelay = currentDelay * API_CONFIG.RETRY_BACKOFF_MULTIPLIER;
            } else {
                logToSupabase({
                    event_type: context.event_type,
                    model_name: context.model,
                    prompt_text: context.prompt,
                    status: 'error',
                    error_message: errorMessage,
                    latency_ms: Date.now() - startTime,
                    metadata: { ...promptMetrics, attempt: i + 1 },
                    job_id: context.job_id
                });
                if (isQuotaError) throw new Error(getUserFriendlyError("RATE_LIMIT_EXCEEDED"), { cause: error });
                throw new Error(getUserFriendlyError(err), { cause: error });
            }
        }
    }
    throw new Error("Request failed after multiple attempts. Please try again later.");
};

export const cleanJsonOutput = (text: string): string => {
    let cleaned = text.trim();
    const codeBlockMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (codeBlockMatch) {
        cleaned = codeBlockMatch[1];
    } else {
        cleaned = cleaned.replace(/^```json/i, '').replace(/^```/, '').replace(/```$/, '');
    }
    return cleaned.trim();
};
