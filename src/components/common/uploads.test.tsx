import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DropZone } from './DropZone';
import { GlobalDragOverlay } from './GlobalDragOverlay';

const drag = (target: Window, type: string, dataTransfer: object) =>
    fireEvent(target, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }));

it('opens the drop screen for files, not for dragged text', () => {
    const onDrop = vi.fn();
    render(<GlobalDragOverlay onDrop={onDrop} />);
    expect(drag(window, 'dragenter', { types: ['text/plain'], files: [] })).toBe(true);
    expect(screen.queryByText('Drop to Analyze')).not.toBeInTheDocument();

    const file = new File(['x'], 'cv.pdf');
    drag(window, 'dragenter', { types: ['Files'], files: [] });
    expect(screen.getByText('Drop to Analyze')).toBeInTheDocument();
    drag(window, 'drop', { types: ['Files'], files: [file] });
    expect(onDrop).toHaveBeenCalledWith([file]);
});

it('ignores a cancelled file picker', () => {
    const onUpload = vi.fn();
    const { container } = render(<DropZone onUpload={onUpload} />);
    const input = container.querySelector('input')!;
    fireEvent.change(input, { target: { files: [] } });
    expect(onUpload).not.toHaveBeenCalled();
    const file = new File(['x'], 'cv.pdf');
    fireEvent.change(input, { target: { files: [file] } });
    expect(onUpload).toHaveBeenCalledWith([file]);
});
