import { useParams } from 'react-router-dom';
import { BadgeCheck, XCircle } from 'lucide-react';
import { useGet } from '@/lib/hooks';
import { PageLoader } from '@/components/ui';

const REASONS: Record<string, string> = {
  NOT_FOUND: 'No ID card matches this code.',
  REPLACED_OR_REVOKED: 'This card has been replaced or cancelled and is no longer valid.',
  NOT_ACTIVE: 'The card holder is no longer an active student or staff member.',
  EXPIRED: 'This card has expired.',
};
const dmy = (s?: string | null) => (s ? s.split('-').reverse().join('-') : '');

/** Opened by the QR code on an ID card: shows whether the card is valid today, with minimal details. */
export default function VerifyId() {
  const { token = '' } = useParams();
  const { data, isLoading } = useGet<any>(`/public/id-cards/verify/${encodeURIComponent(token)}`);
  if (isLoading || !data) return <PageLoader />;
  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <h1 className="text-3xl font-bold">ID card check</h1>
      {data.valid ? (
        <div className="card mt-8 flex gap-4 border-emerald-200 bg-emerald-50 p-6">
          <BadgeCheck className="h-8 w-8 shrink-0 text-emerald-600" />
          <div>
            <p className="font-semibold text-emerald-900">Valid ID card</p>
            <p className="mt-1 text-sm text-emerald-800"><b>{data.name}</b> ({data.code}) · {data.role}</p>
            <p className="mt-1 text-xs text-emerald-700">Card {data.cardNumber}{data.validUntil ? ` · valid until ${dmy(data.validUntil)}` : ''}</p>
          </div>
        </div>
      ) : (
        <div className="card mt-8 flex gap-4 border-rose-200 bg-rose-50 p-6">
          <XCircle className="h-8 w-8 shrink-0 text-rose-600" />
          <div>
            <p className="font-semibold text-rose-900">Not valid</p>
            <p className="mt-1 text-sm text-rose-800">{REASONS[data.reason] ?? REASONS.NOT_FOUND}</p>
            {data.cardNumber && <p className="mt-1 text-xs text-rose-700">Card {data.cardNumber}{data.name ? ` · ${data.name}` : ''}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
