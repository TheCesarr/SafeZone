import { lazy, Suspense } from 'react';
import { loadEmojiPicker } from '../utils/lazyEmojiPicker';

const Picker = lazy(loadEmojiPicker);

// Drop-in replacement for emoji-picker-react's default export, loaded on first use.
const EmojiPicker = (props) => {
    const width = props.width ?? 350;
    const height = props.height ?? 450;
    return (
        <Suspense
            fallback={(
                <div className="sz-emoji-loading" style={{ width, height }} role="status">
                    Emojiler yükleniyor…
                </div>
            )}
        >
            <Picker {...props} />
        </Suspense>
    );
};

export default EmojiPicker;
