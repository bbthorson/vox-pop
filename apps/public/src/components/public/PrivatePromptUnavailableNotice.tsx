import { EditorialNotice, EDITORIAL_NOTICE_ACTION_CLASS } from './EditorialNotice';

export function PrivatePromptUnavailableNotice() {
    return (
        <EditorialNotice
            title="This private prompt isn't available"
            action={
                <a href="/" className={EDITORIAL_NOTICE_ACTION_CLASS}>
                    Go to Vox Pop
                </a>
            }
        >
            This link may have expired, been taken back by the sender, or never existed.
        </EditorialNotice>
    );
}
