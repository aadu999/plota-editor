import { formatMoney } from '@acme/core';
export const Price = ({ value }: { value: number }) => formatMoney(value);
