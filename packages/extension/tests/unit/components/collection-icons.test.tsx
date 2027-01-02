import { render } from '@testing-library/react'
import * as Icons from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ icon: undefined as string | undefined }))

vi.mock('@/components/hooks/useBookmarks', () => ({
  useBookmarks: () => ({ bookmarks: [] })
}))
vi.mock('@/components/hooks/useCollections', () => ({
  useCollections: () => ({
    collections: [
      { id: 'c1', name: 'Docs', icon: state.icon, created_at: 1, updated_at: 1 }
    ]
  })
}))
vi.mock('@/components/hooks/providers/useSettingsProvider', () => ({
  useSettings: () => ({ settings: { showHiddenBookmarks: false } })
}))
vi.mock('@/components/hooks/providers/useToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() })
}))
vi.mock('@/components/hooks/providers/useConfirmProvider', () => ({
  useConfirm: () => vi.fn(),
  useChoose: () => vi.fn()
}))
vi.mock('@/components/hooks/providers/useDeleteWithUndoProvider', () => ({
  useDeleteCollection: () => vi.fn()
}))
vi.mock('@/components/hooks/useTrash', () => ({
  useTrash: () => ({ trash: [] })
}))
vi.mock('@/components/hooks/useBookmarkActions', () => ({
  useBookmarkActions: () => ({ moveToCollection: vi.fn() })
}))

import CollectionHeader from '@/components/parts/CollectionHeader'
import CollectionTree from '@/components/parts/CollectionTree'
import { COLLECTION_ICONS, getIconByName } from '@/components/ui/IconPicker'

/**
 * Names saved in existing vaults. Add new ones, but never remove any: the
 * collections using it would silently turn into folders.
 */
const SAVED_NAMES = `
  Folder Star Heart Bookmark Tag Pin Flag Archive Inbox Save Layers Grid
  Briefcase Building Clipboard Calendar Clock Mail Send Megaphone Target
  Trophy Code Terminal Bug Cpu Database Server HardDrive Laptop Monitor
  Smartphone Tablet Bot Network Wifi Usb Plug QrCode Palette Pen Pencil Edit
  Highlighter Scissors Ruler Image Camera Video Film Clapperboard Figma
  Music Headphones Speaker Mic Radio Podcast Play Tv Gamepad2 Dices Puzzle
  Guitar Drum Users User MessageCircle Phone Share ThumbsUp Smile Github
  Gitlab Twitter Facebook Instagram Linkedin Youtube Dribbble Codepen Slack
  Chrome Rss Book Library GraduationCap School University Brain Lightbulb
  Atom Beaker FlaskConical Microscope Telescope Calculator Languages Wallet
  CreditCard Banknote DollarSign Euro Bitcoin PiggyBank Scale Landmark
  ShoppingBag ShoppingCart Store Gift Ticket Plane Car Bus Train Truck Ship
  Sailboat Bike Map MapPin Compass Navigation Globe Home Lamp Utensils
  ChefHat Coffee Wine Pizza Apple Egg Cake IceCream Grape Dumbbell
  Stethoscope Syringe Baby Sun Moon Cloud Snowflake Wind Waves Tornado
  Umbrella Flame Sunrise Mountain TreePine Flower Leaf Sprout Shrub Cat Dog
  Fish PawPrint Feather Settings Wrench Hammer Key Lock Shield Fingerprint
  Search Eye Bell Timer Hourglass ToggleLeft Printer Webcam Flashlight Watch
  Newspaper Paperclip Link Download Upload Rocket Zap Sparkles Crown Diamond
  Gem Hexagon Anchor Tent Sword HandMetal Skull Ghost Ear MousePointer
  Voicemail Volume2 Trash
`
  .trim()
  .split(/\s+/)

describe('collection icons', () => {
  it('shows every icon users may have picked as that same icon', () => {
    const lucide = Icons as unknown as Record<string, Icons.LucideIcon>
    const offered = COLLECTION_ICONS.map(({ name }) => name)

    for (const name of SAVED_NAMES) {
      expect(offered).toContain(name)
      expect(lucide[name], name).toBeDefined()
      expect(getIconByName(name), name).toBe(lucide[name])
    }
  })

  it.each([
    ['Rocket', 'lucide-rocket'],
    ['NotAnIcon', 'lucide-folder'],
    [undefined, 'lucide-folder']
  ])('shows %s as %s in the tree and in the header', (icon, className) => {
    state.icon = icon

    const tree = render(
      <CollectionTree
        selectedCollectionId={null}
        onSelectCollection={vi.fn()}
      />
    )
    const header = render(<CollectionHeader collectionId='c1' />)

    for (const { container } of [tree, header]) {
      expect(container.querySelector(`.${className}`)).not.toBeNull()
    }
  })
})
