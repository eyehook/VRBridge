export const operationName = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const failure = (requestId, code, message) => ({ requestId, success: false, error: { code, message } });
