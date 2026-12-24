import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LocalizedErrorBoundary } from './LocalizedErrorBoundary';

const Broken = () => { throw new Error('bad data'); };

it('clears the error when it goes on to show another section, but not before', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = (name: string, content: React.ReactNode) => <LocalizedErrorBoundary componentName={name}>{content}</LocalizedErrorBoundary>;
    const { rerender } = render(page('Resume Tab', <Broken />));
    rerender(page('Resume Tab', <Broken />));
    expect(screen.getByText('Failed to load Resume Tab')).toBeInTheDocument();
    rerender(page('Posting Tab', <p>The posting</p>));
    expect(screen.getByText('The posting')).toBeInTheDocument();
    vi.restoreAllMocks();
});
