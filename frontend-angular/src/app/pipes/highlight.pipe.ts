import { Pipe, PipeTransform } from '@angular/core';

/**
 * Hebt Vorkommen des Suchbegriffs im Text optisch hervor (hellgrüner <mark>).
 * Escaped den Text zuerst, damit [innerHTML]-Binding XSS-sicher bleibt.
 * Ohne Suchbegriff wird der escapede Text unverändert zurückgegeben.
 */
@Pipe({
  name: 'highlight',
  standalone: true,
})
export class HighlightPipe implements PipeTransform {
  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  transform(value: string | null | undefined, query: string | null | undefined): string {
    if (value == null) return '';
    const escaped = this.escapeHtml(String(value));
    const q = (query || '').trim();
    if (!q) return escaped;
    const escapedQuery = this.escapeHtml(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return escaped.replace(
      new RegExp(`(${escapedQuery})`, 'gi'),
      '<mark class="search-hit">$1</mark>',
    );
  }
}
