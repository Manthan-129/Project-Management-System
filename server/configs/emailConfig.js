const DEFAULT_SENDER_NAME = "DevDash Support";

class EmailConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = "EmailConfigError";
        this.code = "EMAIL_CONFIG_MISSING";
    }
}

const getEmailConfig = (env = process.env) => ({
    apiKey: env.BREVO_API_KEY?.trim() || "",
    senderEmail: env.BREVO_SENDER_EMAIL?.trim() || "",
    senderName: env.BREVO_SENDER_NAME?.trim() || DEFAULT_SENDER_NAME,
});

const getSenderAddress = (displayName = DEFAULT_SENDER_NAME, env = process.env) => {
    const { senderEmail } = getEmailConfig(env);
    if (!senderEmail) {
        throw new EmailConfigError("Email service is not configured. Missing: BREVO_SENDER_EMAIL");
    }

    const safeName = String(displayName || DEFAULT_SENDER_NAME).replaceAll('"', '\\"');
    return `"${safeName}" <${senderEmail}>`;
};

const assertEmailConfig = (env = process.env) => {
    const config = getEmailConfig(env);
    const missing = [];

    if (!config.apiKey) missing.push("BREVO_API_KEY");
    if (!config.senderEmail) missing.push("BREVO_SENDER_EMAIL");

    if (missing.length > 0) {
        throw new EmailConfigError(`Email service is not configured. Missing: ${missing.join(", ")}`);
    }

    return config;
};

module.exports = {
    EmailConfigError,
    getEmailConfig,
    assertEmailConfig,
    getSenderAddress,
};
