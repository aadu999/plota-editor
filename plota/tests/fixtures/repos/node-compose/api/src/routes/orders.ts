import { Router } from 'express';
import { pool, redis, queue } from '../db';

export const ordersRouter = Router();

ordersRouter.get('/:id', async (req, res) => {
  const cached = await redis.get(`order:${req.params.id}`);
  if (cached) return res.json(JSON.parse(cached));
  const { rows } = await pool.query('select * from orders where id = $1', [req.params.id]);
  res.json(rows[0]);
});

ordersRouter.post('/', async (req, res) => {
  const { rows } = await pool.query('insert into orders (customer_id, total) values ($1, $2) returning *', [req.body.customerId, req.body.total]);
  await fetch('https://api.stripe.com/v1/payment_intents', { method: 'POST' });
  await queue.add('receipt', { orderId: rows[0].id });
  res.status(201).json(rows[0]);
});
