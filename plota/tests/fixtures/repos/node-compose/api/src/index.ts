import express from 'express';
import { ordersRouter } from './routes/orders';

const app = express();
app.use(express.json());
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/orders', ordersRouter);
app.listen(Number(process.env.PORT ?? 3000));
