import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import qrcode from 'qrcode-generator';

/**
 * EPC QR code ("SEPA credit transfer"): most European banking apps scan it and fill in the
 * account, name, amount and reference. Spec: EPC069-12, version 002 (BIC optional), UTF-8.
 */
export function epcPayload(o: {
  iban: string;
  name: string;
  cents: number;
  reference: string;
}): string {
  return [
    'BCD',
    '002',
    '1',
    'SCT',
    '',
    o.name.slice(0, 70),
    o.iban,
    'EUR' + (o.cents / 100).toFixed(2),
    '',
    '',
    o.reference.slice(0, 140),
  ].join('\n');
}

/** A QR code drawn as one SVG path (no images or inline HTML, so nothing for the CSP to block). */
@Component({
  selector: 'app-payment-qr',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      [attr.viewBox]="'0 0 ' + qr().size + ' ' + qr().size"
      shape-rendering="crispEdges"
      role="img"
      [attr.aria-label]="label()"
    >
      <!-- Black on white on purpose: banking apps need full contrast to scan it. -->
      <rect [attr.width]="qr().size" [attr.height]="qr().size" fill="#fff" />
      <path [attr.d]="qr().path" fill="#000" />
    </svg>
  `,
  styles: `
    :host {
      display: block;
      inline-size: 200px;
      max-inline-size: 100%;
    }
    svg {
      display: block;
      inline-size: 100%;
      block-size: auto;
      border-radius: 8px;
    }
  `,
})
export class PaymentQr {
  readonly data = input.required<string>();
  readonly label = input('Payment QR code');

  protected readonly qr = computed(() => {
    // EPC codes are UTF-8 (names like Kazlauskė); the library's default keeps only the low byte.
    const prev = qrcode.stringToBytes;
    qrcode.stringToBytes = (text: string) => Array.from(new TextEncoder().encode(text));
    try {
      const q = qrcode(0, 'M');
      q.addData(this.data(), 'Byte');
      q.make();
      const n = q.getModuleCount();
      const quiet = 4;
      let path = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (q.isDark(r, c)) path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
        }
      }
      return { size: n + quiet * 2, path };
    } finally {
      qrcode.stringToBytes = prev;
    }
  });
}
