import React from 'react';
import { requireProfile } from '@/lib/auth/require-profile';
import CreatePrivatePromptForm from '@/components/features/prompt/CreatePrivatePromptForm';
import FocusCard from '@/components/layout/FocusCard';

interface PageProps {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function NewPrivatePromptPage(props: PageProps) {
    await requireProfile();
    const searchParams = await props.searchParams;
    const to = typeof searchParams?.to === 'string' ? searchParams.to : undefined;

    return (
        <FocusCard>
            <CreatePrivatePromptForm initialRecipient={to} />
        </FocusCard>
    );
}
