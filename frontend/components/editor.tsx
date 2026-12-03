"use client";
import "@/app/globals.css";
import React, { useEffect, useRef, useState } from "react";
import isEqual from "fast-deep-equal";
import "@blocknote/mantine/style.css";
import { BlockNoteView } from "@blocknote/mantine";
import {
  UnnestBlockButton,
  ColorStyleButton,
  FileReplaceButton,
  FileCaptionButton,
  BasicTextStyleButton,
  BlockTypeSelect,
  FormattingToolbarController,
  FormattingToolbar,
  TextAlignButton,
  NestBlockButton,
  CreateLinkButton,
  useCreateBlockNote,
} from "@blocknote/react";
import { AIButton } from "./custom-ai-button";
import { Block, BlockNoteEditor, type PartialBlock } from "@blocknote/core";
import { useEditDocument } from "@/hooks/useUpdateDocument";
import { useTheme } from "next-themes";
import { useDebounce } from "@/hooks/useDebounce";
import { deleteFileApi } from "@/lib/api/file";
import { toast } from "sonner";
import { uploadFiles } from "@/lib/uploadthing";
import { cn } from "@/lib/utils";

interface EditorProps {
  docId: string;
  initialContent?: PartialBlock[];
  editable?: boolean;
  isGuest?: boolean;
  isDemo?: boolean;
  onSaveGuest?: (blocks: PartialBlock[]) => void;
}

const Editor = ({ docId, initialContent, editable, isGuest = false, isDemo = false, onSaveGuest }: EditorProps) => {
  const { resolvedTheme } = useTheme();
  const [previousImages, setPreviousImages] = useState<Set<string>>(new Set());
  const { mutate: updateDocument } = useEditDocument();
  const [content, setContent] = useState<PartialBlock[]>(initialContent || []);
  const debouncedValue: string | PartialBlock[] = useDebounce(content, 5000);
  const lastSavedContentRef = useRef<PartialBlock[]>(initialContent || []);
  const hasEditedRef = useRef<boolean>(false);

  const uploadFile = async (file: File): Promise<string> => {
    try {
      const res = await uploadFiles("documentImage", {
        files: [file],
      });
      if (res && res[0]) {
        return res[0].ufsUrl;
      }
    } catch (error) {
      console.log("Error uploading file", error);
      toast.error("Error uploading file");
      return "";
    }
    return "";
  };
  const onChange = ():void=>{
    
    const currentBlocks: Block[] = editor.document;
    const extractImageUrls = (blocks: PartialBlock[]): Set<string> => {
      const urls = new Set<string>();
    
      for (const block of blocks) {
        if (
          block.type === "image" &&
          block.props &&
          typeof block.props === "object" &&
          "url" in block.props &&
          typeof block.props.url === "string"
        ) {
          urls.add(block.props.url);
        }
      }
    
      return urls;
    };
    const currentImages:Set<string> = extractImageUrls(currentBlocks);
     
      
    const removedImages: string[] = [...previousImages].filter(
      (image) => !currentImages.has(image)
    );

    
    if( removedImages.length > 0 && removedImages.some(url => url.trim()!=='')  ) {
      removedImages.forEach(async (url):Promise<void> => {
        if(url === undefined || url === null || url === "") return;
        try {
          await deleteFileApi(url);
        } catch (err) {
          console.error("Failed to delete image:", url, err);
        }
      });
    }
    setPreviousImages(currentImages);
    hasEditedRef.current = true;
    setContent(currentBlocks);
  }
  useEffect(() => {
    if (!hasEditedRef.current) return;
    if (debouncedValue.length === 0) return;
    if (isEqual(debouncedValue, lastSavedContentRef.current)) {
      return;
    }
    lastSavedContentRef.current = debouncedValue as PartialBlock[];
    if (isGuest) {
      onSaveGuest?.(debouncedValue as PartialBlock[]);
      return;
    }
    updateDocument({
      docId,
      data: { content: { version: "0.31.2", blocks: debouncedValue as PartialBlock[] } },
    });
  }, [debouncedValue, docId, isGuest, onSaveGuest, updateDocument]);

  const editor: BlockNoteEditor = useCreateBlockNote({
    initialContent: initialContent ? initialContent : undefined,
    uploadFile,
  });

  return (
    <div className={cn("flex-grow", isDemo ? "overflow-visible" : "overflow-y-auto")}>
        <article className="pt-8 md:py-8 outline-none focus:outline-none">
          <BlockNoteView
            formattingToolbar={false}
            editor={editor}
            theme={resolvedTheme === "dark" ? "dark" : "light"}
            editable={editable}
            onChange={onChange}
            className="outline-none focus:outline-none focus-visible:outline-none"
          >
            <FormattingToolbarController
              formattingToolbar={() => (
                <FormattingToolbar>
                  <BlockTypeSelect key={"blockTypeSelect"} />
                  {editable && <AIButton key={"aiButton"} />}
                  <FileCaptionButton key={"fileCaptionButton"} />
                  <FileReplaceButton key={"replaceFileButton"} />
                  <BasicTextStyleButton
                    basicTextStyle={"bold"}
                    key={"boldStyleButton"}
                  />
                  <BasicTextStyleButton
                    basicTextStyle={"italic"}
                    key={"italicStyleButton"}
                  />
                  <BasicTextStyleButton
                    basicTextStyle={"underline"}
                    key={"underlineStyleButton"}
                  />
                  <BasicTextStyleButton
                    basicTextStyle={"strike"}
                    key={"strikeStyleButton"}
                  />
                  <BasicTextStyleButton
                    key={"codeStyleButton"}
                    basicTextStyle={"code"}
                  />
                  <TextAlignButton
                    textAlignment={"left"}
                    key={"textAlignLeftButton"}
                  />
                  <TextAlignButton
                    textAlignment={"center"}
                    key={"textAlignCenterButton"}
                  />
                  <TextAlignButton
                    textAlignment={"right"}
                    key={"textAlignRightButton"}
                  />
                  <ColorStyleButton key={"colorStyleButton"} />
                  <NestBlockButton key={"nestBlockButton"} />
                  <UnnestBlockButton key={"unnestBlockButton"} />
                  <CreateLinkButton key={"createLinkButton"} />
                </FormattingToolbar>
              )}
            />
          </BlockNoteView>
        </article>
    </div>
  );
};

export default Editor;
