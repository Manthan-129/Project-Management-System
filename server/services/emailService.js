const { assertEmailConfig } = require("../configs/emailConfig");

const BREVO_EMAIL_URL = "https://api.brevo.com/v3/smtp/email";
const DEFAULT_TIMEOUT_MS = 10000;

class BrevoEmailError extends Error {
    constructor(message, statusCode) {
        super(message);
        this.name = "BrevoEmailError";
        this.statusCode = statusCode;
    }
}

const toRecipients = (value, fieldName = "to") => {
    if (!value) {
        if (fieldName === "to") {
            throw new BrevoEmailError("Email payload is invalid. 'to' is required.");
        }
        return undefined;
    }

    return (Array.isArray(value) ? value : [value]).map((recipient) => {
        if (typeof recipient === "string") return { email: recipient };
        if (recipient && typeof recipient === "object" && recipient.email) {
            return {
                email: recipient.email,
                ...(recipient.name ? { name: recipient.name } : {}),
            };
        }
        throw new BrevoEmailError(`Email payload contains an invalid ${fieldName} recipient.`);
    });
};

const getSenderName = (from, fallback) => {
    if (typeof from !== "string") return fallback;
    const match = from.match(/^\s*"?(.+?)"?\s*<[^<>]+>\s*$/);
    return match?.[1]?.replaceAll('\\"', '"').trim() || fallback;
};

const sendEmail = async (mailOptions, {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) => {
    if (!mailOptions || typeof mailOptions !== "object") {
        throw new BrevoEmailError("Email payload is invalid.");
    }
    if (typeof fetchImpl !== "function") {
        throw new BrevoEmailError("Email delivery requires a supported Node.js fetch implementation.");
    }

    const config = assertEmailConfig();
    const body = {
        sender: {
            name: getSenderName(mailOptions.from, config.senderName),
            email: config.senderEmail,
        },
        to: toRecipients(mailOptions.to),
        subject: mailOptions.subject || "",
    };

    if (mailOptions.html) body.htmlContent = mailOptions.html;
    if (mailOptions.text) body.textContent = mailOptions.text;
    if (mailOptions.cc) body.cc = toRecipients(mailOptions.cc, "cc");
    if (mailOptions.bcc) body.bcc = toRecipients(mailOptions.bcc, "bcc");
    if (mailOptions.replyTo) {
        const [replyTo] = toRecipients(mailOptions.replyTo, "reply-to");
        body.replyTo = replyTo;
    }
    if (mailOptions.tags) body.tags = mailOptions.tags;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetchImpl(BREVO_EMAIL_URL, {
            method: "POST",
            headers: {
                accept: "application/json",
                "api-key": config.apiKey,
                "content-type": "application/json",
            },
            body: JSON.stringify(body),
            signal: controller.signal,
        });

        if (!response.ok) {
            const statusMessage = response.status === 401 || response.status === 403
                ? "Brevo rejected the API credentials or sender configuration."
                : `Brevo email delivery failed with HTTP ${response.status}.`;
            throw new BrevoEmailError(statusMessage, response.status);
        }

        const responseText = await response.text();
        if (!responseText) return {};
        try {
            return JSON.parse(responseText);
        } catch {
            throw new BrevoEmailError("Brevo returned an invalid response.");
        }
    } catch (error) {
        if (error instanceof BrevoEmailError) throw error;
        if (controller.signal.aborted) {
            throw new BrevoEmailError("Brevo email delivery timed out.");
        }
        throw new BrevoEmailError("Unable to reach Brevo email delivery service.");
    } finally {
        clearTimeout(timeout);
    }
};

module.exports = sendEmail;
module.exports.BrevoEmailError = BrevoEmailError;