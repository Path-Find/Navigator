import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Contact } from './Contact';

const send = () => {
    render(<Contact />);
    const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByPlaceholderText(label), { target: { value } });
    type('Full Name', 'Dana');
    type('Email Address', 'dana@example.com');
    type(/how we can help/, 'Hello there');
    fireEvent.submit(screen.getByPlaceholderText('Full Name').closest('form')!);
};

afterEach(() => vi.unstubAllGlobals());

it('sends what was typed, then clears the form', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal('fetch', fetch);
    send();
    expect(await screen.findByRole('status')).toHaveTextContent('Message sent');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ name: 'Dana', email: 'dana@example.com', company: '', message: 'Hello there' });
    await waitFor(() => expect(screen.getByPlaceholderText(/how we can help/)).toHaveValue(''));
});

it('keeps the message when it could not be sent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Too many messages right now.' }, { status: 429 })));
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many messages right now.');
    expect(screen.getByPlaceholderText(/how we can help/)).toHaveValue('Hello there');
});
