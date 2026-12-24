import React, { useEffect, useState } from 'react';
import { useResumeContext } from '../resume/context/ResumeContext';
import { ResumeEditor, ResumeLoading } from '../resume/ResumeEditor';

const ResumeModule: React.FC = () => {
    const { refreshResumes, isLoading } = useResumeContext();
    const [isRefreshed, setIsRefreshed] = useState(false);

    // Claude can change the resume while the app is open, so read it again each time the page opens.
    // The editor waits for that: it copies the entries when it opens, and saving an outdated copy
    // would remove the ones Claude added.
    useEffect(() => {
        let mounted = true;
        void refreshResumes().then(() => { if (mounted) setIsRefreshed(true); });
        return () => { mounted = false; };
    }, [refreshResumes]);

    return isRefreshed && !isLoading ? <ResumeEditor /> : <ResumeLoading />;
};

export default ResumeModule;
