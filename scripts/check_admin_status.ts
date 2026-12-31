const email = process.argv[2];
if (!email) {
    console.error('Usage: tsx scripts/check_admin_status.ts <account-email>');
    process.exit(1);
}

async function checkStatus() {
    // Loaded here so that a missing argument stops the script before any client is made.
    const { supabase } = await import('./src/services/supabase');

    const { data: profile, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('email', email)
        .maybeSingle();

    if (error) {
        console.error('Database Error:', error);
    } else if (profile) {
        console.log(`Profile found for ${email}:`);
        console.log(JSON.stringify(profile, null, 2));
    } else {
        console.log(`No profile found for ${email}.`);
    }
}

checkStatus();
