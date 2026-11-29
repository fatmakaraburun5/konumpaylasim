/** Faz 15: ses önizlemesi (cihazda yerel bildirim sesi ayarlardan duyulur; burada sessiz kalır). */
import type { ContactSound } from '@konum/core';

export function previewContactSound(_s: ContactSound): void {
  // Cihazda önizleme için ayrı ses oynatıcı eklenmedi [Varsayım]: seçilen ses ilk bildirimde duyulur.
}
