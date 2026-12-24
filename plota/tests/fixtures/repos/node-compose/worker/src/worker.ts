import { Worker } from 'bullmq';
import nodemailer from 'nodemailer';

new Worker('emails', async (job) => {
  await nodemailer.createTransport({}).sendMail({ to: job.data.email, subject: 'Your receipt' });
});
