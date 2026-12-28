import { createContext } from "react";

/** 開いている「共有された会話」の ID（根拠の原文を共有の API から取る。D-7303）。自分の会話では null。 */
export const SharedConversationContext = createContext<string | null>(null);
