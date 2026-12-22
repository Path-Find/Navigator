import React, { useState } from 'react';
import { MessageSquare, Send, User, AtSign, Building } from 'lucide-react';
import { Alert } from '../../components/ui/Alert';
import { getUserFriendlyError } from '../../utils/errorMessages';

export const Contact: React.FC = () => {
    const [sending, setSending] = useState(false);
    const [result, setResult] = useState<{ sent: boolean; message: string } | null>(null);

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const form = e.currentTarget;
        setSending(true);
        setResult(null);
        try {
            const res = await fetch('/api/contact', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(Object.fromEntries(new FormData(form))),
            });
            const body = await res.json().catch(() => null) as { success?: boolean; error?: string } | null;
            if (!res.ok || !body?.success) throw new Error(body?.error || 'Your message was not sent. Please try again.');
            form.reset();
            setResult({ sent: true, message: 'Thanks for reaching out.' });
        } catch (err) {
            setResult({ sent: false, message: getUserFriendlyError(err) });
        } finally {
            setSending(false);
        }
    };

    return (
        <div className="min-h-screen bg-white dark:bg-black text-neutral-900 dark:text-white pt-24 pb-20">
            <div className="max-w-6xl mx-auto px-4">
                <div className="grid lg:grid-cols-2 gap-16 items-start">
                    {/* Left Side: Content */}
                    <div className="space-y-8">
                        <div>
                            <div className="inline-flex items-center justify-center p-3 bg-neutral-50 dark:bg-neutral-900/20 text-neutral-600 dark:text-neutral-400 rounded-2xl mb-6">
                                <MessageSquare className="w-8 h-8" />
                            </div>
                            <h1 className="text-5xl md:text-6xl font-black tracking-tight mb-6">
                                Get in <span className="text-neutral-600 dark:text-neutral-400">Touch</span>
                            </h1>
                            <p className="text-xl text-neutral-500 dark:text-neutral-400 leading-relaxed font-medium">
                                Have questions about Navigator Pro, enterprise licensing, or just want to share feedback? We're here to help you scale your career.
                            </p>
                        </div>

                        <p className="text-sm font-bold text-neutral-500 dark:text-neutral-400">
                            Send us a message using the form and we’ll get back to you.
                        </p>
                    </div>

                    {/* Right Side: Form */}
                    <div className="relative">
                        <div className="absolute inset-0 bg-neutral-500/10 blur-3xl rounded-[3rem]" />
                        <form
                            onSubmit={handleSubmit}
                            className="relative bg-white dark:bg-neutral-900 p-8 md:p-10 rounded-[2.5rem] border border-neutral-200 dark:border-neutral-800 shadow-2xl space-y-6"
                        >
                            <div className="space-y-4">
                                <div className="relative">
                                    <User className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400" />
                                    <input
                                        type="text"
                                        required
                                        name="name"
                                        maxLength={200}
                                        placeholder="Full Name"
                                        className="w-full pl-12 pr-4 py-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800 border-none focus:ring-2 focus:ring-neutral-500 dark:text-white transition-all text-sm font-bold"
                                    />
                                </div>

                                <div className="relative">
                                    <AtSign className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400" />
                                    <input
                                        type="email"
                                        required
                                        name="email"
                                        maxLength={254}
                                        placeholder="Email Address"
                                        className="w-full pl-12 pr-4 py-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800 border-none focus:ring-2 focus:ring-neutral-500 dark:text-white transition-all text-sm font-bold"
                                    />
                                </div>

                                <div className="relative">
                                    <Building className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400" />
                                    <input
                                        type="text"
                                        name="company"
                                        maxLength={200}
                                        placeholder="Company (Optional)"
                                        className="w-full pl-12 pr-4 py-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800 border-none focus:ring-2 focus:ring-neutral-500 dark:text-white transition-all text-sm font-bold"
                                    />
                                </div>

                                <textarea
                                    required
                                    name="message"
                                    maxLength={5000}
                                    placeholder="Tell us how we can help..."
                                    rows={4}
                                    className="w-full px-6 py-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800 border-none focus:ring-2 focus:ring-neutral-500 dark:text-white transition-all text-sm font-bold resize-none"
                                />
                            </div>

                            {result && (
                                <div role={result.sent ? 'status' : 'alert'}>
                                    <Alert
                                        variant={result.sent ? 'success' : 'error'}
                                        title={result.sent ? 'Message sent' : 'Not sent'}
                                        message={result.message}
                                    />
                                </div>
                            )}

                            <button
                                disabled={sending}
                                className="disabled:opacity-60 w-full py-4 bg-neutral-600 hover:bg-neutral-700 text-white font-black rounded-2xl shadow-xl shadow-neutral-500/20 flex items-center justify-center gap-2 group transition-all active:scale-[0.98]"
                            >
                                {sending ? 'Sending...' : 'Send Message'} <Send className="w-4 h-4 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                            </button>
                        </form>
                    </div>
                </div>
            </div>
        </div>
    );
};
