export const ADMIN_OPEN = false;
export const PREVIEW_KEY = 'asnConsolePreview';
export const isOpen = (storage, open = ADMIN_OPEN) => open || storage.getItem(PREVIEW_KEY) === '1';
