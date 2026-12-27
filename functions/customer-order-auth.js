export function getCustomerOrderAuthError(auth) {
    if (!auth) return 'unauthenticated';
    const role = auth.token?.role;
    if (auth.token?.firebase?.sign_in_provider === 'anonymous') {
        return role && role !== 'user' ? 'permission-denied' : null;
    }
    return (role || 'user') === 'user' ? null : 'permission-denied';
}
