"use client";

import {
  Block,
  BlockNoteEditor,
  PartialBlock,
} from "@blocknote/core";
import { Components, useBlockNoteEditor, useComponentsContext } from "@blocknote/react";
import { formatTextApi } from "@/lib/api/ai";
import { getApiErrorMessage } from "@/lib/api/client";
import { Sparkles, Loader } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/hooks/redux-hooks";
import { updateFreeAiTrials, updateAiCreditsLeft } from "@/redux/slices/user";

export function AIButton() {
  const editor:BlockNoteEditor = useBlockNoteEditor();
  const Components:Components = useComponentsContext()!;
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const { status } = useAppSelector((state) => state.user);
  const dispatch = useAppDispatch();

  const handleAIResponse = async ():Promise<void> => {
    if (status !== "authenticated") {
      toast.info("Please log in to use AI formatting.");
      return;
    }

    const blocks: Block[] = editor.getSelection()?.blocks ?? [];
    
    const formattedBlocks: PartialBlock[] = await Promise.all(
      blocks.map(async (block): Promise<PartialBlock> => {
        setIsLoading(true);
        if (
          !block.content ||
          !Array.isArray(block.content) ||
          block.content.length === 0
        ) {
          return block;
        }
        const blockContent = block.content[0];
        let selectedText: string;
        if (blockContent.type === "text") {
          if (typeof blockContent.text !== "string" || blockContent.text === "")
            return block;
          selectedText = blockContent.text as string;
        } else if (blockContent.type === "link") {
          if (
            !Array.isArray(blockContent.content) ||
            blockContent.content.length === 0 ||
            typeof blockContent.content[0].text !== "string" ||
            blockContent.content[0].text === ""
          ) {
            return block;
          }
          selectedText = blockContent.content[0].text as string;
        } else return block;

        try {
          const response = await formatTextApi({ selectedText });
          const formattedText = response.data?.formattedText || "";
          if (typeof response.data?.freeAiTrials === "number") {
            dispatch(updateFreeAiTrials(response.data.freeAiTrials));
          }
          if (typeof response.data?.aiCreditsLeft === "number") {
            dispatch(updateAiCreditsLeft(response.data.aiCreditsLeft));
          }
          if (blockContent.type == "text") {
            return {
              ...block,
              content: [
                {
                  ...blockContent,
                  text: formattedText,
                },
              ],
            } as PartialBlock;
          } else {
            return {
              ...block,
              content: [
                {
                  ...blockContent,
                  content: [
                    {
                      ...blockContent.content[0],
                      text: formattedText,
                    },
                  ],
                },
              ],
            } as PartialBlock;
          }
        } catch (error) {
          console.error("Error formatting text:", error);
          toast.error(getApiErrorMessage(error));
          return block;
        } finally {
          setIsLoading(false);
        }
      })
    );

    editor.replaceBlocks(blocks, formattedBlocks);
  };

  return (
    <>
      <Components.FormattingToolbar.Button
        mainTooltip={"Format with AI"}
        onClick={handleAIResponse}
        isDisabled={isLoading}
      >
        {isLoading ? (
          <Loader className="w-4 h-4 animate-spin" />
        ) : (
          <div className="text-xs md:text-base flex flex-col justify-center md:flex-row md:items-center">
            AI <Sparkles className="ml-2 hidden md:block md:w-4 md:h-4" />
          </div>
        )}
      </Components.FormattingToolbar.Button>
    </>
  );
}
