import { createFileRoute } from "@tanstack/react-router";
import { ClustersSettingsPanel } from "../components/settings/ClustersSettings";

export const Route = createFileRoute("/_chat/settings/clusters")({
  component: ClustersSettingsPanel,
});
