import React, { useEffect, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { LoadingState } from '../../components/common/LoadingState';
import { useModal } from '../../contexts/ModalContext';
import { useUser } from '../../contexts/UserContext';
import { getAccessToken } from '../../lib/auth-client';
import { ERROR_MESSAGES, getUserFriendlyError } from '../../utils/errorMessages';

interface Connection { client: string; redirectUri: string }
type Decision = 'allow' | 'deny';

const PROBLEMS: Record<string, string> = {
    invalid_request: ERROR_MESSAGES.CONNECT_INVALID,
    not_allowed: ERROR_MESSAGES.CONNECT_NOT_ALLOWED,
    not_found: ERROR_MESSAGES.CONNECT_OFF,
    sign_in: ERROR_MESSAGES.CONNECT_SIGNED_OUT,
};

/** Without a decision this asks what the request is for. It can also answer with where to go next. */
const send = async (decision?: Decision): Promise<Partial<Connection> & { redirect?: string }> => {
    const res = await fetch('/oauth/approve', {
        method: 'POST',
        headers: { Authorization: `Bearer ${await getAccessToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ request: window.location.search, decision }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(PROBLEMS[body?.error] ?? ERROR_MESSAGES.UNKNOWN_ERROR);
    return body;
};

/** Where Claude sends the user to approve a connection (see api/oauth.ts). Nothing is approved until Allow is pressed. */
export const ConnectPage: React.FC = () => {
    const { user, isLoading } = useUser();
    const { openModal } = useModal();
    const [connection, setConnection] = useState<Connection | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [sending, setSending] = useState<Decision | null>(null);
    const userId = user?.id;

    useEffect(() => {
        if (!userId) return;
        let current = true;
        send().then(({ redirect, client, redirectUri }) => {
            if (!current) return;
            setProblem(null);
            if (redirect) window.location.replace(redirect);
            else if (client && redirectUri) setConnection({ client, redirectUri });
        }, error => { if (current) setProblem(getUserFriendlyError(error)); });
        return () => { current = false; };
    }, [userId]);

    const decide = async (decision: Decision) => {
        setSending(decision);
        setProblem(null);
        try {
            const { redirect } = await send(decision);
            if (redirect) window.location.replace(redirect);
        } catch (error) {
            setProblem(getUserFriendlyError(error));
            setSending(null);
        }
    };

    if (isLoading || (user && !connection && !problem)) return <LoadingState message="Loading..." />;

    return (
        <div className="max-w-md mx-auto px-4 py-12 sm:py-20">
            <Card variant="flat" className="p-6 sm:p-8">
                <h1 className="text-2xl font-black tracking-tight text-neutral-900 dark:text-white">
                    Connect {connection?.client ?? 'Claude'} to Navigator
                </h1>
                {problem && <p role="alert" className="mt-4 text-rose-600 dark:text-rose-400">{problem}</p>}
                {!connection ? !problem && (
                    <>
                        <p className="mt-4 text-neutral-600 dark:text-neutral-300">Sign in to continue.</p>
                        <Button className="mt-6 w-full" onClick={() => openModal('AUTH', { authMode: 'sign-in' })}>Sign in</Button>
                    </>
                ) : (
                    <>
                        <div className="mt-4 space-y-4 text-neutral-600 dark:text-neutral-300">
                            <p>{connection.client} will be able to read and change your resume, jobs, stories and form answers.</p>
                            <p>
                                You'll go to
                                <span className="block font-mono text-sm break-all text-neutral-900 dark:text-white">{connection.redirectUri}</span>
                            </p>
                            <p>Only allow this if you just added Navigator in {connection.client}.</p>
                        </div>
                        <div className="mt-6 flex gap-3">
                            <Button variant="subtle" className="flex-1" disabled={sending !== null} onClick={() => decide('deny')}>Cancel</Button>
                            <Button className="flex-1" disabled={sending !== null} loading={sending === 'allow'} onClick={() => decide('allow')}>Allow</Button>
                        </div>
                    </>
                )}
            </Card>
        </div>
    );
};
