export interface Invoice { id: string; total: number }
export const formatMoney = (n: number): string => `$${n.toFixed(2)}`;
