import React from 'react';
import { sortEntries } from '../constants';
import { PrintHeader } from '../../../components/common/PrintHeader';
import type { ExperienceBlock, ResumeContact } from '../types';

interface ResumePreviewProps {
    blocks: ExperienceBlock[];
    currentBlockIds?: string[];
    header?: ResumeContact & { name: string };
}

const cleanText = (text: string) => {
    if (!text) return text;
    return text
        // PDF imports can split joined letters off a word ("fi eld", "f i nance").
        // Only join a stray pair, never the end of a real word ("staff members").
        .replace(/f ([il]) (?=[a-z])/g, 'f$1')
        .replace(/(?<![\w-])(fi|fl|ff|ti) (?=[a-z])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
};

export const ResumePreview: React.FC<ResumePreviewProps> = ({ blocks: allBlocks, currentBlockIds, header }) => {
    // Same order as the editor, without the entries that are hidden there.
    const blocks = sortEntries(allBlocks.filter(block => block.isVisible !== false), currentBlockIds);
    const summary = blocks.find(b => b.type === 'summary');
    const workExperience = blocks.filter(b => b.type === 'work');
    const education = blocks.filter(b => b.type === 'education');
    const projects = blocks.filter(b => b.type === 'project');
    const skills = blocks.filter(b => b.type === 'skill');
    const volunteer = blocks.filter(b => b.type === 'volunteer');
    const other = blocks.filter(b => b.type === 'other');

    const renderBlock = (block: ExperienceBlock, sectionTitle?: string) => (
        <div key={block.id} className="mb-6 last:mb-0 print:mb-3">
            <div className="flex justify-between items-baseline mb-1 break-after-avoid print:mb-0">
                {/* Hide title if it's just 'Skills' in the Skills section to avoid redundancy */}
                {!(sectionTitle === "Skills" && (block.title.toLowerCase() === 'skills' || block.title.toLowerCase() === 'technical skills')) && block.title && (
                    <h4 className="text-lg print:text-base font-bold text-neutral-900 dark:text-white leading-tight">
                        {cleanText(block.title)}
                    </h4>
                )}
                {block.dateRange && (
                    <span className="text-sm font-medium text-neutral-500 dark:text-neutral-400 shrink-0 ml-auto">
                        {cleanText(block.dateRange)}
                    </span>
                )}
            </div>
            {block.organization && (
                <div className="text-md print:text-sm font-semibold text-neutral-700 dark:text-neutral-300 mb-2 break-after-avoid print:mb-1">
                    {cleanText(block.organization)}
                </div>
            )}
            {block.bullets && block.bullets.length > 0 && (
                <ul className="list-disc ml-4 space-y-1 print:space-y-0">
                    {block.bullets.map((bullet, idx) => bullet.trim() && (
                        <li key={idx} className="break-inside-avoid text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed print:text-[13px] print:leading-snug">
                            {cleanText(bullet)}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );

    const renderSection = (title: string, sectionBlocks: ExperienceBlock[]) => {
        if (sectionBlocks.length === 0) return null;
        return (
            <div className="mb-8 print:mb-5">
                <h3 className="break-after-avoid print:mb-2 text-xs font-black text-neutral-600 dark:text-neutral-400 mb-4 border-b border-neutral-100 dark:border-neutral-900/50 pb-1">
                    {title}
                </h3>
                <div className="space-y-6 print:space-y-3">
                    {sectionBlocks.map(b => renderBlock(b, title))}
                </div>
            </div>
        );
    };

    return (
        <div className="print:border-0 print:rounded-none print:shadow-none print:p-0 print:min-h-0 bg-white dark:bg-neutral-900 p-12 rounded-2xl shadow-sm border border-neutral-100 dark:border-neutral-800 min-h-[1056px] w-full max-w-[816px] mx-auto font-sans">
            {header?.name && blocks.length > 0 && (
                <div className="dark:[&>div]:border-neutral-800 dark:[&_h1]:text-white dark:[&_span]:text-neutral-300">
                    <PrintHeader name={header.name} email={header.email ?? ''} phone={header.phone} website={header.website} />
                </div>
            )}

            {/* Summary */}
            {summary && (
                <div className="mb-10 print:mb-5">
                    <h2 className="text-3xl font-black text-neutral-900 dark:text-white mb-4 tracking-tight print:text-lg print:mb-1">
                        Professional Summary
                    </h2>
                    <div className="space-y-4">
                        {summary.bullets.map((bullet, idx) => bullet.trim() && (
                            <p key={idx} className="text-md print:text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                                {cleanText(bullet)}
                            </p>
                        ))}
                    </div>
                </div>
            )}

            {renderSection("Work Experience", workExperience)}
            {renderSection("Education", education)}
            {renderSection("Projects", projects)}
            {renderSection("Skills", skills)}
            {renderSection("Volunteer", volunteer)}
            {renderSection("Other", other)}

            {blocks.length === 0 && (
                <div className="h-full flex items-center justify-center text-neutral-300 italic">
                    Start adding content to see your preview here...
                </div>
            )}
        </div>
    );
};
