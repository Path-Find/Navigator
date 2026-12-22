/**
 * printService.ts
 * Utility for handling high-fidelity printing/PDF export.
 */

export const printElement = async (
    elementId: string, 
    title: string = 'Document',
    options: {
        css?: string;
        removeSelectors?: string[];
    } = {}
) => {
    const element = document.getElementById(elementId);
    if (!element) return;

    // Create a new window for printing
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
        alert('Please allow popups to download/print documents.');
        return;
    }

    // Clone the element to avoid modifying the original
    const clone = element.cloneNode(true) as HTMLElement;

    // Remove unwanted elements
    if (options.removeSelectors) {
        options.removeSelectors.forEach(selector => {
            const el = clone.querySelector(selector);
            if (el) el.remove();
        });
    }

    // Get all styles from the parent window
    const styles = Array.from(document.styleSheets)
        .map(styleSheet => {
            try {
                return Array.from(styleSheet.cssRules)
                    .map(rule => rule.cssText)
                    .join('');
            } catch (e) {
                // Skip cross-origin stylesheets
                return '';
            }
        })
        .join('\n');

    // Built from here, not with a script in the new window: the site's security
    // policy also covers that window and blocks inline scripts.
    const doc = printWindow.document;
    doc.title = title;
    document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href^="https://fonts.googleapis.com"]')
        .forEach(link => doc.head.append(doc.importNode(link)));
    const style = doc.createElement('style');
    style.textContent = `
        ${styles}
        ${options.css || ''}
        @media print {
            @page { margin: 1cm; size: auto; }
            body { margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
    `;
    doc.head.append(style);
    doc.body.className = 'bg-white';
    const container = doc.createElement('div');
    container.className = 'print-container p-4';
    container.append(...Array.from(clone.childNodes, node => doc.importNode(node, true)));
    doc.body.append(container);

    // Let the font load, but never hold the dialog up for long.
    await new Promise(resolve => setTimeout(resolve, 50));
    await Promise.race([doc.fonts?.ready, new Promise(resolve => setTimeout(resolve, 3000))]);
    printWindow.focus();
    printWindow.print();
};
