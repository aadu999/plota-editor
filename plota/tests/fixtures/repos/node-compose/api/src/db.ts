import { Pool } from 'pg';
import Redis from 'ioredis';
import { Queue } from 'bullmq';

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const redis = new Redis(process.env.REDIS_URL!);
export const queue = new Queue('emails', { connection: redis });
