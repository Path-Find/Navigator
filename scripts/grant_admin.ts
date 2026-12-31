const email = process.argv[2];
if (!email) {
    console.error('Usage: tsx scripts/grant_admin.ts <account-email>');
    process.exit(1);
}

async function grantAdmin() {
    // Loaded here so that a missing argument stops the script before any client is made.
    const { supabase } = await import('./src/services/supabase');

    const { data: user } = await supabase
        .from('profiles')
        .select('id')
        .eq('email', email)
        .single();

    if (user) {
        await supabase
            .from('profiles')
            .update({ is_admin: true, is_tester: true })
            .eq('id', user.id);
        console.log(`Successfully granted admin/tester status to ${email}`);
    } else {
        console.log(`User ${email} not found in profiles table.`);
    }
}

grantAdmin();
