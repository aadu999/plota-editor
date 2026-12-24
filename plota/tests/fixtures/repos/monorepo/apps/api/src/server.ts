import Fastify from 'fastify';
import { PrismaClient } from '@prisma/client';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import type { Invoice } from '@acme/core';

const prisma = new PrismaClient();
const sqs = new SQSClient({});
const app = Fastify();

app.get('/invoices', async () => prisma.invoice.findMany());
app.post('/invoices', async (req) => {
  const invoice: Invoice = await prisma.invoice.create({ data: req.body as never });
  await sqs.send(new SendMessageCommand({ QueueUrl: process.env.QUEUE_URL, MessageBody: invoice.id }));
  return invoice;
});
app.listen({ port: 4000 });
