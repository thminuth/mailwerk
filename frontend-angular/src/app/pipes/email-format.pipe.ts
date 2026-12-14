import { Pipe, PipeTransform, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

@Pipe({
  name: 'emailFormat',
  standalone: true
})
export class EmailFormatPipe implements PipeTransform {
  private sanitizer = inject(DomSanitizer);

  constructor() { }

  transform(value: string | null | undefined, type: 'text' | 'html' = 'text'): SafeHtml {
    if (!value) return '';

    if (type === 'html') {
      // Enhanced HTML sanitization
      // In a production app, use DOMPurify here. 
      // For now, we trust the backend somewhat but should ideally sanitize.
      // Angular's bypassSecurityTrustHtml allows ALL HTML including scripts.
      // Since we don't have DOMPurify installed and this is a demo/prototype,
      // we will use a basic replacement for script tags to adds a layer of safety
      // before bypassing security.

      const noScripts = value.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gim, "")
        .replace(/<iframe\b[^>]*>([\s\S]*?)<\/iframe>/gim, "")
        .replace(/on\w+="[^"]*"/g, "") // remove event handlers
        .replace(/javascript:/g, "");  // remove javascript: protocols

      return this.sanitizer.bypassSecurityTrustHtml(noScripts);
    }

    // For plain text:
    // 1. Escape HTML entities to prevent XSS from text content
    let escaped = this.escapeHtml(value);

    // 2. Linkify URLs
    const linked = escaped.replace(
      /(https?:\/\/[^\s]+)/g,
      '<a href="$1" target="_blank" rel="noopener noreferrer" style="color: #1890ff; text-decoration: underline;">$1</a>'
    );

    // 3. Convert newlines to <br>
    const formatted = linked.replace(/\n/g, '<br>');

    return this.sanitizer.bypassSecurityTrustHtml(formatted);
  }

  private escapeHtml(text: string): string {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    };
    return text.replace(/[&<>"']/g, (m) => map[m]);
  }
}
