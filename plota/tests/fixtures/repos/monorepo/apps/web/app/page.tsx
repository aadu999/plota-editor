import { Price } from '@acme/ui';
import type { Invoice } from '@acme/core';

export default async function Page() {
  const res = await fetch(`${process.env.API_URL}/invoices`);
  const invoices: Invoice[] = await res.json();
  return invoices.map((i) => Price({ value: i.total }));
}
