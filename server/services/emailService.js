const sendEmail = async (mailOptions) => {
    try {
        const apiKey = process.env.BREVO_API_KEY;
        const senderEmail = process.env.BREVO_SENDER_EMAIL;
        const senderName = process.env.BREVO_SENDER_NAME || "DevDash Support";

        if (!apiKey || !senderEmail) {
            throw new Error("Brevo API configuration is missing");
        }

        const recipients = Array.isArray(mailOptions.to)
            ? mailOptions.to.map((recipient) => {
                if (typeof recipient === "string") {
                    return { email: recipient };
                }
                return recipient;
            })
            : [{ email: mailOptions.to }];

        const response = await fetch(
            "https://api.brevo.com/v3/smtp/email",
            {
                method: "POST",
                headers: {
                    "accept": "application/json",
                    "api-key": apiKey,
                    "content-type": "application/json",
                },
                body: JSON.stringify({
                    sender: {
                        name: senderName,
                        email: senderEmail,
                    },
                    to: recipients,
                    subject: mailOptions.subject,
                    htmlContent: mailOptions.html,
                    textContent: mailOptions.text,
                }),
            }
        );

        const result = await response.json();

        if (!response.ok) {
            throw new Error(
                result.message || `Brevo API Error: ${response.status}`
            );
        }

        console.log("Email sent successfully:", result.messageId);

        return result;

    } catch (error) {
        console.error("Brevo email delivery failed:", error.message);
        throw error;
    }
};

module.exports = sendEmail;