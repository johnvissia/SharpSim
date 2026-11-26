'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarFooter,
} from '@/components/ui/sidebar';
import {
  LayoutDashboard,
  Store,
  GraduationCap,
  Ticket,
  BarChart3,
  BrainCircuit,
  Database,
  History,
  Target,
  UserRound,
} from 'lucide-react';
import { Logo } from '@/components/shared/logo';
import { AuthButton } from '@/components/auth/auth-button';

const navItems = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/model', label: 'Models', icon: BrainCircuit },
  { href: '/my-picks', label: 'Picks', icon: Ticket },
  { href: '/stats', label: 'Stats', icon: BarChart3 },
  { href: '/data', label: 'Data', icon: Database },
  { href: '/accuracy', label: 'Accuracy', icon: History },
  { href: '/player-props', label: 'Props', icon: UserRound },
  { href: '/prop-hub', label: 'Prop Hub', icon: Target },
  { href: '/store', label: 'Store', icon: Store },
  { href: '/coaching', label: 'Coaching (To Be Continued)', icon: GraduationCap },
];

export function AppSidebar() {
  const pathname = usePathname();

  return (
    <Sidebar variant="sidebar" collapsible="icon">
      <SidebarHeader>
        <div className="flex items-center gap-2">
          <Logo />
          <span className="text-lg font-semibold text-sidebar-foreground">
            SharpSim
          </span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarMenu>
          {navItems.map((item) => (
            <SidebarMenuItem key={item.label}>
              <SidebarMenuButton
                asChild
                isActive={pathname === item.href}
                tooltip={item.label}
              >
                <Link href={item.href}>
                  <item.icon />
                  <span>{item.label}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarContent>
      <SidebarFooter>
        <AuthButton />
      </SidebarFooter>
    </Sidebar>
  );
}
