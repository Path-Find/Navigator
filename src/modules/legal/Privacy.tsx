import React, { useEffect } from 'react';
import { Shield, Lock, Database, EyeOff, Server, Trash2 } from 'lucide-react';
import { useUser } from '../../contexts/UserContext';
import { LATEST_TOS_VERSION } from '../../constants';

export const Privacy: React.FC = () => {
    const { setAcceptedTosVersion } = useUser();

    useEffect(() => {
        // Automatically mark as seen/accepted when user arrives at this page
        setAcceptedTosVersion(LATEST_TOS_VERSION);
    }, [setAcceptedTosVersion]);

    const SimpleCard = ({ icon: Icon, title, description, color }: { icon: React.ElementType; title: string; description: string; color: { bg: string; text: string; accent: string; iconBg: string } }) => (
        <div className={`group relative h-full flex flex-col p-6 rounded-3xl border transition-all duration-300 ${color.bg} ${color.accent} hover:shadow-xl hover:-translate-y-1`}>
            <div className={`mb-4 inline-flex items-center justify-center w-12 h-12 rounded-2xl ${color.iconBg} text-white shadow-lg group-hover:scale-110 group-hover:rotate-3 transition-transform duration-300`}>
                <Icon className="w-6 h-6" />
            </div>
            <h3 className={`text-lg font-bold mb-2 ${color.text}`}>
                {title}
            </h3>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                {description}
            </p>
        </div>
    );

    const cards = [
        {
            id: 'no-training',
            icon: EyeOff,
            title: 'We Don\'t Train on Your Work',
            description: "Navigator uses Google's Gemini API. Your data is not used to train Google's global models under the API terms we use.",
            colors: {
                bg: 'bg-neutral-50/50 dark:bg-neutral-500/5',
                text: 'text-neutral-600 dark:text-neutral-400',
                accent: 'border-neutral-500/10 dark:border-neutral-500/20',
                iconBg: 'bg-neutral-600',
            },
            colSpan: 'md:col-span-1'
        },
        {
            id: 'encryption',
            icon: Lock,
            title: 'Your Account Is Protected',
            description: "Your account data is protected with access controls and encryption in transit and at rest.",
            colors: {
                bg: 'bg-emerald-50/50 dark:bg-emerald-500/5',
                text: 'text-emerald-600 dark:text-emerald-400',
                accent: 'border-emerald-500/10 dark:border-emerald-500/20',
                iconBg: 'bg-emerald-600',
            },
            colSpan: 'md:col-span-1'
        },
        {
            id: 'cloud',
            icon: Server,
            title: 'Syncs Safely',
            description: "When you sync across devices, your account data travels through encrypted connections and remains protected by account access controls.",
            colors: {
                bg: 'bg-neutral-50/50 dark:bg-neutral-500/5',
                text: 'text-neutral-600 dark:text-neutral-400',
                accent: 'border-neutral-500/10 dark:border-neutral-500/20',
                iconBg: 'bg-neutral-600',
            },
            colSpan: 'md:col-span-1'
        },
        {
            id: 'tracking',
            icon: Database,
            title: 'No Creepy Tracking',
            description: "We don't sell your data or follow you around the web. You're the customer, not the product.",
            colors: {
                bg: 'bg-rose-50/50 dark:bg-rose-500/5',
                text: 'text-rose-600 dark:text-rose-400',
                accent: 'border-rose-500/10 dark:border-rose-500/20',
                iconBg: 'bg-rose-600',
            },
            colSpan: 'md:col-span-1'
        },
        {
            id: 'data',
            icon: Trash2,
            title: 'You\'re in Control',
            description: "Export your data or delete your account anytime. It's your stuff, we're just holding the door.",
            colors: {
                bg: 'bg-amber-50/50 dark:bg-amber-500/5',
                text: 'text-amber-600 dark:text-amber-400',
                accent: 'border-amber-500/10 dark:border-amber-500/20',
                iconBg: 'bg-amber-600',
            },
            colSpan: 'md:col-span-1'
        }
    ];

    return (
        <div className="min-h-screen bg-white dark:bg-black text-neutral-900 dark:text-white pt-24 pb-20">
            <div className="max-w-5xl mx-auto px-4">

                <div className="max-w-3xl mx-auto text-center mb-16">
                    <div className="inline-flex items-center justify-center p-3 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-400 rounded-2xl mb-6">
                        <Shield className="w-8 h-8" />
                    </div>
                    <h1 className="text-4xl md:text-5xl font-black tracking-tight mb-6">
                        Your Privacy is Our <span className="text-emerald-600 dark:text-emerald-400">Business Model</span>
                    </h1>
                    <p className="text-xl text-neutral-500 dark:text-neutral-400 leading-relaxed">
                        Navigator operates on a simple promise: you pay for the tool (or use the free tier), and we don't sell your data. You can export your data or delete your account anytime.
                    </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-8 mb-32">
                    {cards.map((card) => (
                        <div key={card.id} className={`${card.colSpan} h-full`}>
                            <SimpleCard
                                icon={card.icon}
                                title={card.title}
                                description={card.description}
                                color={card.colors}
                            />
                        </div>
                    ))}
                </div>

                {/* Privacy Policy Content */}
                <div className="relative max-w-3xl mx-auto">
                    <div className="relative z-10">
                        <p className="text-sm font-medium text-neutral-400 dark:text-neutral-500 mb-4 uppercase tracking-widest">
                            Effective Date: December 31, 2026
                        </p>

                        <div className="prose prose-neutral dark:prose-invert prose-lg md:prose-xl prose-headings:font-black prose-headings:tracking-tight prose-a:text-emerald-600 dark:prose-a:text-emerald-400 prose-a:no-underline hover:prose-a:underline">
                            <p className="lead text-neutral-600 dark:text-neutral-400">
                                This Privacy Policy describes how Navigator ("we," "our," or "us") collects, uses, and discloses your information in connection with our services, website, and applications (collectively, the "Service").
                            </p>

                            <div className="space-y-20 mt-20">
                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        1. Information We Collect
                                    </h3>
                                    <div className="space-y-6">
                                        <p>
                                            <strong>Account Information:</strong> When you create an account, we collect your name, email address, and authentication credentials. We use Neon for secure authentication and data management. Signing in sets a Neon cookie that keeps you signed in, and Navigator also saves some data in your browser&apos;s storage. If you use the contact form, we store your name, email, message and any company you give. If you join the waitlist, we store your email.
                                        </p>
                                        <p>
                                            <strong>User Content:</strong> We store the resumes, job descriptions, transcripts, and career goals you upload or generate. This data is associated with your account and is protected by Row Level Security (RLS) and encryption at rest.
                                        </p>
                                        <p>
                                            <strong>Usage Data:</strong> We use Vercel Web Analytics to count page views, which helps us prioritize improvements. It may record the time, the page address (without anything after a ? or #), the address that referred you, your country, region and city, and your device and browser. It sets no cookies; Vercel tells visitors apart with a code made from each request and discards it after 24 hours. We also count the AI analyses on your account to apply plan limits.
                                        </p>
                                        <p>
                                            <strong>AI Quality and Safety Logs:</strong> Navigator keeps a record of AI prompts and responses, linked to your account, in its own database. Google processes them to provide the Gemini API and may keep them for a limited time to detect abuse. Optional request logging in Google AI Studio is turned off. Navigator does not routinely review these records; we access them case-by-case when needed for a support request, complaint, refund, quality investigation, or abuse report. Do not submit information you are not comfortable sending to Google Gemini.
                                        </p>
                                    </div>
                                </section>

                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        2. How We Use Your Information
                                    </h3>
                                    <div className="space-y-6">
                                        <p>
                                            We use the information we collect to provide, maintain, and improve the Service. Specifically:
                                        </p>
                                        <ul className="list-none space-y-4 pl-0">
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>To provide the Service:</strong> Enabling you to analyze jobs, track skills, and manage your career roadmap.</span>
                                            </li>
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>To improve the Service:</strong> Using aggregated, anonymous data to optimize our AI prompts and UI design.</span>
                                            </li>
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>To communicate:</strong> Sending account-related notifications or updates about the Service.</span>
                                            </li>
                                        </ul>
                                        <p>
                                            <strong>AI Processing:</strong> Navigator uses Google&apos;s Gemini API. The content you submit may include resumes, job descriptions, and other career information. It is <strong>not used to train Google&apos;s global models</strong> under the API terms we use, but Google may keep prompts and responses for a limited time to detect abuse. We review Navigator logs only when needed for support, complaints, refunds, quality investigations, or abuse reports.
                                        </p>
                                    </div>
                                </section>

                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        3. Data Retention & Deletion
                                    </h3>
                                    <div className="space-y-6">
                                        <p>
                                            We retain your information for as long as your account is active or as needed to provide you the Service.
                                        </p>
                                        <p>
                                            <strong>Manual Deletion:</strong> You can delete specific resumes or data points at any time through the application interface.
                                        </p>
                                        <p>
                                            <strong>Account Deletion:</strong> If you choose to delete your account, your account data, including resumes and history, will be permanently deleted from our active databases. Contact messages and waitlist entries are included only if they use your account&apos;s email and you have verified it. Some non-identifiable aggregate data may be retained for analytical purposes.
                                        </p>
                                    </div>
                                </section>

                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        4. Data Sharing and Disclosure
                                    </h3>
                                    <div className="space-y-6">
                                        <p>
                                            We do not sell your personal data. We only share information with third parties in the following circumstances:
                                        </p>
                                        <ul className="list-none space-y-4 pl-0">
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>Sub-processors:</strong> Essential service providers like Neon (Database/Auth), Google Cloud (AI Analysis), and Vercel (Hosting/Analytics). Pages also load fonts from Google, so your browser contacts Google directly.</span>
                                            </li>
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>Legal Requirements:</strong> If required by law to comply with a subpoena or similar legal process.</span>
                                            </li>
                                        </ul>
                                    </div>
                                </section>

                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        5. International Data Transfers
                                    </h3>
                                    <div className="space-y-6">
                                        <p>
                                            Our Service is hosted in the United States. If you are accessing the Service from outside the U.S., please be aware that your information may be transferred to, stored, and processed in the U.S. where our servers are located. We use standard contractual clauses to ensure your data remains protected.
                                        </p>
                                    </div>
                                </section>

                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        6. Your Rights and Control
                                    </h3>
                                    <div className="space-y-6">
                                        <p>
                                            Depending on your location (e.g., EU/GDPR or California/CCPA), you may have specific rights regarding your data:
                                        </p>
                                        <ul className="list-none space-y-4 pl-0">
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>Access & Export:</strong> Request a copy of your data in a portable format.</span>
                                            </li>
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>Correction:</strong> Update inaccurate or incomplete information.</span>
                                            </li>
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>Deletion:</strong> Request that we erase your personal data.</span>
                                            </li>
                                            <li className="flex gap-4">
                                                <div className="mt-2.5 w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                                                <span><strong>Object or Restrict:</strong> Object to certain types of processing.</span>
                                            </li>
                                        </ul>
                                    </div>
                                </section>

                                <section>
                                    <h3 className="text-lg md:text-xl font-bold mb-4">
                                        7. Contact Us
                                    </h3>
                                    <p>
                                        If you have any questions or concerns about this Privacy Policy, please contact our data protection team:
                                    </p>
                                    <p className="mt-6">
                                        Please use the <a href="/contact" className="font-bold text-emerald-600 dark:text-emerald-400">Contact page</a> so we can route your request correctly.
                                    </p>
                                </section>
                            </div>
                        </div>
                    </div>
                </div>

                <div className="mt-20 pt-12 border-t border-neutral-100 dark:border-neutral-800 text-center">
                    <p className="text-sm text-neutral-500 dark:text-neutral-400">
                        Last Updated: December 2026
                    </p>
                </div>
            </div>
        </div>
    );
};
