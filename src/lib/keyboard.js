const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'color', 'file']);

export const isEditableTarget = (target, { allowSelect = false } = {}) => {
    if (!target || typeof target.closest !== 'function') return false;
    if (target.isContentEditable) return true;
    const field = target.closest('input, textarea, select');
    if (!field) return false;

    const tagName = field.tagName.toLowerCase();
    if (tagName === 'select') return !allowSelect;

    // A focused range/checkbox isn't a text-editing context: app shortcuts
    // such as undo and save should still work there.
    if (tagName === 'input' && NON_TEXT_INPUTS.has(field.type)) {
        return false;
    }

    return true;
};
