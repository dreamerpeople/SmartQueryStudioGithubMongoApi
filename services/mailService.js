/**
 * @file services/mailService.js
 * @description Service for sending emails via SMTP or Local Outlook Desktop.
 */

const nodemailer = require('nodemailer');
const ejs = require('ejs');
const path = require('path');
const { exec } = require('child_process');
const fs = require('fs');
require('dotenv').config();

const MAIL_STRATEGY = process.env.MAIL_STRATEGY || 'DESKTOP'; // 'SMTP' or 'DESKTOP'

/**
 * Strategy 1: SMTP Transporter (Outlook/Office 365)
 */
const createSmtpTransporter = () => {
    return nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.office365.com',
        port: process.env.SMTP_PORT || 587,
        secure: false, // TLS
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
        tls: {
            ciphers: 'SSLv3'
        }
    });
};

/**
 * Strategy 2: Outlook Desktop COM Automation (via PowerShell)
 */
const sendViaDesktop = async (to, subject, htmlBody) => {
    return new Promise((resolve, reject) => {
        const scriptPath = path.join(__dirname, '../scripts/sendOutlookDesktop.ps1');
        
        // Escape quotes for PowerShell
        const escapedBody = htmlBody.replace(/"/g, '""');
        const command = `powershell.exe -ExecutionPolicy Bypass -File "${scriptPath}" -to "${to}" -subject "${subject}" -body "${escapedBody}"`;

        exec(command, (error, stdout, stderr) => {
            if (error) {
                console.error('[MailService Desktop Error]', stderr);
                return reject(new Error(`Desktop Mail Error: ${stderr || error.message}`));
            }
            console.log('[MailService Desktop Success]', stdout);
            resolve(stdout);
        });
    });
};

/**
 * Main Service Class
 */
class MailService {
    /**
     * Sends an email using the configured strategy.
     * 
     * @param {Object} options - Email options.
     * @param {string} options.to - Recipient email.
     * @param {string} options.subject - Email subject.
     * @param {string} options.template - EJS template name (e.g., 'query-result').
     * @param {Object} options.data - Data for the template.
     */
    static async sendMail({ to, subject, template, data }) {
        if (!to) throw new Error('Recipient email is required.');

        try {
            const templatePath = path.join(__dirname, `../templates/${template}.ejs`);
            const html = await ejs.renderFile(templatePath, data);

            if (MAIL_STRATEGY === 'SMTP') {
                const transporter = createSmtpTransporter();
                const info = await transporter.sendMail({
                    from: process.env.DEFAULT_FROM_EMAIL || process.env.SMTP_USER,
                    to,
                    subject,
                    html,
                });
                console.log('[MailService SMTP Success]', info.messageId);
                return info;
            } else {
                console.log('[MailService] Using Desktop Strategy');
                return await sendViaDesktop(to, subject, html);
            }
        } catch (error) {
            console.error('[MailService Error]', error.message);
            throw error;
        }
    }
}

module.exports = MailService;
