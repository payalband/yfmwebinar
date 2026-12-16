// SPDX-License-Identifier: AGPL-3.0-only
import { errorMessage, guarded } from '../../common/utils.ts';
import { toast } from '../../common/ui/toast.ts';

// Runs the host action `request()` for the button `btn`: one at a time per `key`, with the button disabled meanwhile.
// `onSuccess(result)` gets the server's answer; a failure is shown as a toast.
export function runButtonAction<T>(
    btn: HTMLButtonElement,
    key: string,
    request: () => Promise<T>,
    onSuccess: (result: T) => void = () => {},
): Promise<void> {
    return guarded(key, async () => {
        btn.disabled = true;
        try {
            onSuccess(await request());
        } catch (err) {
            toast(errorMessage(err), 'error');
        } finally {
            btn.disabled = false;
        }
    });
}
