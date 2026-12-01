import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: 'Infinity Services | Custom Software for Small Businesses',
    loadComponent: () => import('./pages/home/home.component').then((m) => m.HomeComponent),
  },
  {
    path: 'services',
    title: 'Services | Infinity Services',
    loadComponent: () => import('./pages/services/services.component').then((m) => m.ServicesComponent),
  },
  { path: 'products', redirectTo: 'projects' },
  {
    path: 'projects',
    title: 'Projects | Infinity Services',
    loadComponent: () => import('./pages/products/products.component').then((m) => m.ProductsComponent),
  },
  {
    path: 'about',
    title: 'About | Infinity Services',
    loadComponent: () => import('./pages/about/about.component').then((m) => m.AboutComponent),
  },
  {
    path: 'contact',
    title: 'Contact | Infinity Services',
    loadComponent: () => import('./pages/contact/contact.component').then((m) => m.ContactComponent),
  },
  {
    path: 'support',
    title: 'Get help | Infinity Services',
    loadComponent: () => import('./pages/support/support.component').then((m) => m.SupportComponent),
  },
  {
    path: 'legal',
    title: 'Legal | Infinity Services',
    loadComponent: () => import('./pages/legal/legal.component').then((m) => m.LegalComponent),
  },
  {
    // Private business admin. Lazy-loaded, so public visitors never download it.
    path: 'admin',
    loadChildren: () => import('./admin/admin.routes').then((m) => m.ADMIN_ROUTES),
  },
  {
    // Client portal: magic-link sign-in, each client sees only their own account.
    path: 'portal',
    loadChildren: () => import('./portal/portal.routes').then((m) => m.PORTAL_ROUTES),
  },
  { path: '**', redirectTo: '' },
];
