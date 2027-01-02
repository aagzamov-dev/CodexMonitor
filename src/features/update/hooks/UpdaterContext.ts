import { createContext } from "react";
import type { useUpdater } from "./useUpdater";

export const UpdaterContext = createContext<ReturnType<typeof useUpdater> | null>(null);
