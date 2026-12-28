import type { ObjectType } from "@wasms/core";
import {
  AppWindow,
  ArrowLeftRight,
  Braces,
  Crosshair,
  Database,
  Eye,
  Flag,
  Globe,
  KeyRound,
  Package,
  Plug,
  Shield,
  SlidersHorizontal,
  User,
  UserCheck,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/** The five node families of the graph (plan Section 5.2), also used to group types elsewhere. */
export type Family = "zone" | "operation" | "actor" | "data" | "callout" | "root";

export interface TypeMeta {
  label: string;
  plural: string;
  icon: LucideIcon;
  family: Family;
}

export const TYPE_META: Record<ObjectType, TypeMeta> = {
  application: { label: "Application", plural: "Applications", icon: AppWindow, family: "root" },
  targetScope: { label: "Target Scope", plural: "Target Scopes", icon: Globe, family: "zone" },
  interface: { label: "Interface", plural: "Interfaces", icon: Plug, family: "zone" },
  interaction: { label: "Interaction", plural: "Interactions", icon: ArrowLeftRight, family: "operation" },
  observation: { label: "Observation", plural: "Observations", icon: Eye, family: "operation" },
  state: { label: "State", plural: "States", icon: UserCheck, family: "actor" },
  principal: { label: "Principal", plural: "Principals", icon: User, family: "actor" },
  role: { label: "Role", plural: "Roles", icon: Users, family: "actor" },
  authScheme: { label: "Auth Scheme", plural: "Auth Schemes", icon: KeyRound, family: "actor" },
  context: { label: "Context", plural: "Contexts", icon: SlidersHorizontal, family: "actor" },
  shape: { label: "Shape", plural: "Shapes", icon: Braces, family: "data" },
  entity: { label: "Entity", plural: "Entities", icon: Database, family: "data" },
  workflow: { label: "Workflow", plural: "Workflows", icon: Workflow, family: "data" },
  control: { label: "Control", plural: "Controls", icon: Shield, family: "callout" },
  technology: { label: "Technology", plural: "Technologies", icon: Package, family: "callout" },
  finding: { label: "Finding", plural: "Findings", icon: Flag, family: "callout" },
  engagement: { label: "Engagement", plural: "Engagements", icon: Crosshair, family: "callout" },
};

/** Display order for type lists: surface first, then actors, data, callouts. */
export const TYPE_ORDER: ObjectType[] = [
  "application",
  "targetScope",
  "interface",
  "interaction",
  "state",
  "principal",
  "role",
  "authScheme",
  "context",
  "workflow",
  "shape",
  "entity",
  "control",
  "technology",
  "finding",
  "engagement",
];
