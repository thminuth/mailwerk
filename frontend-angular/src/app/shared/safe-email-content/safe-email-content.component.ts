import { CommonModule } from '@angular/common';
import { Component, HostListener, Input, ViewEncapsulation } from '@angular/core';
import { SafeHtml } from '@angular/platform-browser';

@Component({
  selector: 'app-safe-email-content',
  standalone: true,
  imports: [CommonModule],
  template: `<div class="email-container" [class.pre-wrap]="preWrap" [innerHTML]="content"></div>`,
  styles: [`
    :host {
      display: block;
      width: 100%;
      background-color: white;
      color: #333;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      overflow-x: auto;
    }
    .email-container {
      width: 100%;
      height: 100%;
      line-height: 1.6;
      font-size: 14px;
    }
    .email-container img {
      max-width: 100% !important;
      height: auto !important;
    }
    .email-container a, :host a {
      color: #1890ff !important;
      text-decoration: underline !important;
      cursor: pointer !important;
    }
    /* Ensure tables don't break layout */
    .email-container table {
      max-width: 100% !important;
      /* table-layout: fixed !important; */ /* Some emails might break with fixed layout */
    }
    .pre-wrap {
      white-space: pre-wrap;
    }
  `],
  encapsulation: ViewEncapsulation.ShadowDom
})
export class SafeEmailContentComponent {
  @Input() content: SafeHtml | string = '';
  @Input() preWrap: boolean = false;

  @HostListener('click', ['$event'])
  onHostClick(event: MouseEvent): void {
    const path = event.composedPath ? event.composedPath() : [];
    let anchor: HTMLAnchorElement | null = null;

    for (const target of path) {
      if (target instanceof HTMLElement && target.tagName === 'A') {
        anchor = target as HTMLAnchorElement;
        break;
      }
    }

    if (!anchor && event.target instanceof HTMLElement) {
      anchor = (event.target as HTMLElement).closest('a');
    }

    if (anchor) {
      const href = anchor.getAttribute('href');
      if (href && (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:'))) {
        event.preventDefault();
        event.stopPropagation();
        this.openExternalUrl(href);
      }
    }
  }

  private openExternalUrl(url: string): void {
    // Check if running in Electron environment
    if (typeof window !== 'undefined' && window.require) {
      try {
        const { shell } = window.require('electron');
        if (shell && shell.openExternal) {
          shell.openExternal(url);
          return;
        }
      } catch (e) {
        console.warn('Failed to use Electron shell.openExternal:', e);
      }
    }

    // Fallback for standard web browser
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
