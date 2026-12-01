/** Products the support hub covers. Keep in sync with api/_lib/support.ts. */
export type SupportProduct = 'infinitrack' | 'infiniherd' | 'infinimarket' | 'website' | 'other';

export interface SupportProductInfo {
  value: SupportProduct;
  label: string;
  /** One line shown under the name on the public support page. */
  blurb: string;
  /** The live app, when there is one. */
  url?: string;
  /** The product's Vercel project, for the admin's quick links. */
  vercelProject?: string;
}

export const SUPPORT_PRODUCTS: SupportProductInfo[] = [
  {
    value: 'infinitrack',
    label: 'InfiniTrack',
    blurb: 'Inventory, costs, and store sync',
    url: 'https://infinitrack.app',
    vercelProject: 'infinitrack',
  },
  {
    value: 'infiniherd',
    label: 'InfiniHerd',
    blurb: 'Livestock records (beta)',
    vercelProject: 'infiniherd',
  },
  {
    value: 'infinimarket',
    label: 'InfiniMarket',
    blurb: 'Market sales and orders',
    vercelProject: 'infinimarket',
  },
  {
    value: 'website',
    label: 'My website or custom tool',
    blurb: 'Something I built or support for you',
    vercelProject: 'infinityservicesmn-web',
  },
  { value: 'other', label: 'Something else', blurb: 'Not sure where it fits' },
];

export function productLabel(value: string): string {
  return SUPPORT_PRODUCTS.find((p) => p.value === value)?.label ?? value;
}
