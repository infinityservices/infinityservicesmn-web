import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { NavbarComponent } from './shared/navbar/navbar.component';
import { FooterComponent } from './shared/footer/footer.component';
import { startSiteAnalytics } from './shared/analytics';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, NavbarComponent, FooterComponent],
  templateUrl: './app.component.html',
})
export class AppComponent {
  private readonly router = inject(Router);

  constructor() {
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe((e) => {
        // The admin's dark theme lives on <html>; drop it everywhere else.
        if (!/^\/admin(\/|\?|#|$)/.test(e.urlAfterRedirects)) {
          document.documentElement.classList.remove('admin-dark');
        }
      });
    startSiteAnalytics(this.router);
  }

  /** The admin area and client portal have their own layouts, without the public navbar and footer. */
  readonly ownLayout = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => hasOwnLayout(e.urlAfterRedirects)),
    ),
    { initialValue: typeof location !== 'undefined' && hasOwnLayout(location.pathname) },
  );
}

export function hasOwnLayout(url: string): boolean {
  return /^\/(admin|portal)(\/|\?|#|$)/.test(url);
}
