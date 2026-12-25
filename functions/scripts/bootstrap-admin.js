import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const email = process.argv[2]?.trim().toLowerCase();
if (!email || process.argv.length !== 4 || process.argv[3] !== '--confirm-admin' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('Usage: node functions/scripts/bootstrap-admin.js <admin-email> --confirm-admin');
    process.exitCode = 1;
} else {
    initializeApp({
        credential: applicationDefault(),
        projectId: 'delivery-app-cfaec'
    });

    try {
        const auth = getAuth();
        const user = await auth.getUserByEmail(email);
        const existingRole = user.customClaims?.role;
        if (existingRole && existingRole !== 'user' && existingRole !== 'admin') {
            throw new Error(`Account already has the ${existingRole} staff role.`);
        }
        await auth.setCustomUserClaims(user.uid, {
            ...user.customClaims,
            role: 'admin'
        });
        console.log(`Administrator access granted to ${email}. Sign out and sign back in to refresh the role.`);
    } catch (error) {
        console.error(`Unable to bootstrap administrator access: ${error.message}`);
        process.exitCode = 1;
    }
}
