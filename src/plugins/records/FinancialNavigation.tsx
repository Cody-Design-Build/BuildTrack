import { ChevronDown } from 'lucide-react';
import type { MoneyTab } from '../sdk';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface Props {
  tabs: Pick<MoneyTab, 'id' | 'label' | 'flow'>[];
  tab: string;
  select: (id: string) => void;
}

export function FinancialNavigation({ tabs, tab, select }: Props) {
  return (
    <nav className="j-tabs flex-wrap" aria-label="Financials views">
      {['overview', 'transactions'].map(id => (
        <button key={id} type="button" className={tab === id ? 'j-tab active' : 'j-tab'}
          aria-current={tab === id ? 'page' : undefined} onClick={() => select(id)}>
          {id === 'overview' ? 'Overview' : 'Transactions'}
        </button>
      ))}
      {(['in', 'out'] as const).map(flow => {
        const items = tabs.filter(item => item.flow === flow);
        if (!items.length) return null;
        const current = items.find(item => item.id === tab);
        const group = flow === 'in' ? 'Money in' : 'Money out';
        return (
          <DropdownMenu key={flow}>
            <DropdownMenuTrigger asChild>
              <button type="button" className={'j-tab inline-flex max-w-full items-center gap-1' + (current ? ' active' : '')}
                aria-label={current ? group + ', ' + current.label : group}>
                <span className="truncate">{current?.label ?? group}</span>
                <ChevronDown className="size-4 shrink-0 opacity-70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuRadioGroup value={tab} onValueChange={select}>
                {items.map(item => (
                  <DropdownMenuRadioItem key={item.id} value={item.id}>{item.label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </nav>
  );
}
