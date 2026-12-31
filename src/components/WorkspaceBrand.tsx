import type { Db } from '../data';
import { LogoMark } from './LogoMark';

export type Brand = NonNullable<Db['workspaceBrand']>;

function image(value?: string) {
  return typeof value === 'string' && value.startsWith('data:image/webp;base64,') ? value : undefined;
}

export function WorkspaceBrand({ brand, compact, view }: { brand?: Brand; compact?: boolean; view: string }) {
  const icon = image(brand?.icon);
  return (
    <>
      {icon ? <img src={icon} alt="" className="size-6 shrink-0 rounded object-contain" /> : <LogoMark />}
      {!compact && <span className="min-w-0 flex-1 truncate text-left text-base font-semibold tracking-tight" title={view}>{view}</span>}
    </>
  );
}
