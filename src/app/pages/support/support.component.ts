import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { SUPPORT_PRODUCTS, SupportProduct } from '../../shared/support-products';

type SubmitState = 'idle' | 'submitting' | 'success' | 'error';

/**
 * Public "Get help" page for every product. Product apps link here with
 * ?product=infinitrack (and optionally &from=<page url>&version=<app version>).
 */
@Component({
  selector: 'app-support',
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './support.component.html',
  styleUrl: './support.component.scss',
})
export class SupportComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly fb = new FormBuilder();

  readonly products = SUPPORT_PRODUCTS;
  readonly state = signal<SubmitState>('idle');
  readonly errorMessage = signal('');
  readonly ticketNumber = signal<number | null>(null);

  private pageUrl: string | null = null;
  private appVersion: string | null = null;

  readonly form = this.fb.nonNullable.group({
    product: ['' as SupportProduct | '', Validators.required],
    name: ['', [Validators.required, Validators.maxLength(120)]],
    email: ['', [Validators.required, Validators.email, Validators.maxLength(200)]],
    subject: ['', [Validators.required, Validators.maxLength(160)]],
    message: ['', [Validators.required, Validators.maxLength(6000)]],
    website: [''],
  });

  ngOnInit(): void {
    const params = this.route.snapshot.queryParamMap;
    const product = params.get('product');
    if (product && this.products.some((p) => p.value === product)) {
      this.form.controls.product.setValue(product as SupportProduct);
    }
    this.pageUrl = params.get('from');
    this.appVersion = params.get('version');
  }

  pick(value: SupportProduct) {
    this.form.controls.product.setValue(value);
  }

  async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.state.set('submitting');
    this.errorMessage.set('');
    try {
      let response: Response;
      try {
        response = await fetch('/api/support', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...this.form.getRawValue(),
            page_url: this.pageUrl,
            app_version: this.appVersion,
          }),
        });
      } catch {
        throw new Error('Network error. Please check your connection and try again.');
      }
      const body = (await response.json().catch(() => ({}))) as { error?: string; ticket?: number | null };
      if (!response.ok) throw new Error(body.error ?? 'Something went wrong.');
      this.ticketNumber.set(body.ticket ?? null);
      this.state.set('success');
      this.form.reset();
    } catch (err) {
      this.state.set('error');
      this.errorMessage.set(err instanceof Error ? err.message : 'Something went wrong.');
    }
  }
}
