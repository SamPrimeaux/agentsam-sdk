/** RFC 6749 / 7591 error carrier. `status` is the HTTP status a host should return. */
export class OAuthError extends Error {
  constructor(code, description = '', status = 400) {
    super(description || code);
    this.name = 'OAuthError';
    this.code = code;
    this.description = description;
    this.status = status;
  }
}
export const oauthErrorBody = (e) => ({ error: e.code, ...(e.description ? { error_description: e.description } : {}) });
