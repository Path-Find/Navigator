# Security

Navigator is built with privacy and security as its foundation.

- **Authentication & Authorization**: A multi-tier model using Neon Auth with secure login methods and email verification.
- **Data Ownership**: Row Level Security (RLS) ensures users only access their own resumes and analysis history.
- **AI Privacy**: Navigator uses Gemini to analyze resumes and job descriptions.
    - **No Training**: Your resumes, job descriptions, and chats are not used to train Google's global AI models under the API terms we use.
    - **Quality and abuse monitoring**: Navigator keeps a record of AI prompts and responses in its own database. Google processes them to provide the Gemini API and may keep them for a limited time to detect abuse. Optional request logging in Google AI Studio is turned off. Navigator does not routinely review these records; access is case-by-case when needed to investigate a support request, complaint, refund, quality issue, or abuse report.
    - **Isolation**: Data is processed for the requesting account and is not shared with other Navigator users.
- **Secure Integration**: Operations like job scraping are handled in isolated server-side environments (Vercel Functions).
- **Abuse Prevention**: Implements device fingerprinting and email normalization to protect platform integrity.

## Reporting a Vulnerability

If you discover a security vulnerability in this project, please report it via the **[GitHub Private Vulnerability Reporting](https://github.com/ryanphanna/Navigator/security/advisories/new)** tool. Private reports allow for a secure disclosure process before a formal patch is released.

### What to Include

- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

### Response Timeline

- **Initial response**: Within 48 hours
- **Status update**: Within 7 days
- **Resolution**: Depends on severity and complexity
