// Applies only when establishing a new password; existing credentials remain verifiable.
export const PASSWORD_POLICY = Object.freeze({ minLength: 15, maxLength: 128 });

export function validateNewPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, error: 'password_required', message: 'Enter a password.' };
  }
  let length = 0;
  for (const _ of password) {
    if (++length > PASSWORD_POLICY.maxLength) {
      return { ok: false, error: 'password_too_long', message: `Password must be at most ${PASSWORD_POLICY.maxLength} characters.` };
    }
  }
  if (length < PASSWORD_POLICY.minLength) {
    return { ok: false, error: 'password_too_short', message: `Password must be at least ${PASSWORD_POLICY.minLength} characters.` };
  }
  return { ok: true };
}
