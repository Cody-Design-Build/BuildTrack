import type { Db } from '../data';
import { LogoMark } from './LogoMark';

export type Brand = NonNullable<Db['workspaceBrand']>;

export function brandName(brand?: Brand) {
  return typeof brand?.name === 'string' && brand.name.trim() || 'BuildTrack';
}

function image(value?: string) {
  return typeof value === 'string' && value.startsWith('data:image/webp;base64,') ? value : undefined;
}

export function WorkspaceBrand({ brand, compact, view }: { brand?: Brand; compact?: boolean; view: string }) {
  const name = brandName(brand);
  const icon = image(brand?.icon);
  const logo = image(brand?.logo);
  return (
    <>
      {icon ? <img src={icon} alt="" className="size-6 shrink-0 rounded object-contain" /> : <LogoMark />}
      {!compact && <span className="flex min-w-0 flex-1 flex-col items-start text-left" title={name}>
        {logo ? <img src={logo} alt={name} className="h-5 max-w-full object-contain object-left" /> :
          <span className="w-full truncate text-base font-semibold leading-5 tracking-tight">{name}</span>}
        <span className="text-xs font-medium text-muted-foreground">{view}</span>
      </span>}
    </>
  );
}
