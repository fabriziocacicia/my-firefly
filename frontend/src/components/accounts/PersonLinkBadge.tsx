import React from 'react';
import { User } from 'lucide-react';

interface PersonLinkBadgeProps {
  personName?: string | null;
  dense?: boolean;
}

export const PersonLinkBadge: React.FC<PersonLinkBadgeProps> = ({
  personName,
  dense = false,
}) => {
  const toneClass = personName
    ? 'bg-indigo-50 text-indigo-700 border border-indigo-200/70'
    : 'bg-amber-50 text-amber-800 border border-amber-200/70';

  if (dense) {
    return (
      <span
        title={personName ?? undefined}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 max-w-[60%] ${toneClass}`}
      >
        <User className="w-2.5 h-2.5 opacity-70 shrink-0" />
        <span className="truncate">{personName || 'Unlinked'}</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${toneClass}`}
    >
      <User className="w-3 h-3 opacity-70 shrink-0" />
      <span>{personName || 'Unlinked'}</span>
    </span>
  );
};
