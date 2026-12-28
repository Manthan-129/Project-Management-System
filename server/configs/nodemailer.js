require("dotenv").config();
const nodemailer = require("nodemailer");
const { assertEmailConfig } = require("./emailConfig");

let transporter = null;
let transporterKey = "";

const getTransporter = () => {
    const config = assertEmailConfig();
    const nextKey = `${config.smtpHost}:${config.smtpPort}:${config.smtpSecure}:${config.smtpUser}:${config.smtpPass}`;

    if (transporter && transporterKey === nextKey) {
        return transporter;
    }

    transporterKey = nextKey;
    transporter = nodemailer.createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpSecure,
        auth: {
            user: config.smtpUser,
            pass: config.smtpPass,
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        tls: {
            rejectUnauthorized: false,
        },
    });

    if (process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test") {
        transporter.verify().catch((err) => {
            console.warn(`SMTP verify warning: ${err.message}`);
        });
    }

    return transporter;
};

const getSenderAddress = (displayName = "DevDash Support") => {
    const email = process.env.BREVO_SENDER_EMAIL;

    if (!email) {
        throw new Error("BREVO_SENDER_EMAIL is missing");
    }

    return `"${displayName}" <${email}>`;
};

module.exports = {
    getTransporter,
    getSenderAddress,
};
