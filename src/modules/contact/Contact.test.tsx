import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Contact } from './Contact';

it('says the message was not sent, and keeps it', () => {
    render(<Contact />);
    const message = screen.getByPlaceholderText(/how we can help/);
    fireEvent.change(message, { target: { value: 'Hello there' } });
    fireEvent.submit(message.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent("can't send messages yet");
    expect(message).toHaveValue('Hello there');
});
