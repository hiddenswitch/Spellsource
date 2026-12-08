import React, { useCallback, useState } from 'react'
import type { Entity } from '../../../__generated__/client'
import styles from './overlay.module.css'

interface MulliganOverlayProps {
  cards: Entity[]
  onConfirm: (discardedIndices: number[]) => void
  onHoverStart?: (entity: Entity) => void
  onHoverEnd?: () => void
}

export const MulliganOverlay: React.FC<MulliganOverlayProps> = ({ cards, onConfirm, onHoverStart, onHoverEnd }) => {
  const [discarded, setDiscarded] = useState<Set<number>>(new Set())

  const toggleCard = useCallback((index: number) => {
    setDiscarded((prev) => {
      const next = new Set(prev)
      if (next.has(index)) {
        next.delete(index)
      } else {
        next.add(index)
      }
      return next
    })
  }, [])

  const handleConfirm = useCallback(() => {
    onConfirm(cards.flatMap((_, index) => discarded.has(index) ? [index] : []))
  }, [cards, discarded, onConfirm])

  return (
    <div className={styles.mulliganOverlay}>
      <fieldset className={styles.mulliganCards}>
        <legend className={styles.mulliganTitle}>Choose cards to replace</legend>
        {cards.map((card, i) => (
          <label
            key={card.id}
            className={styles.mulliganCard}
            onMouseEnter={() => onHoverStart?.(card)}
            onMouseLeave={() => onHoverEnd?.()}
            onFocus={() => onHoverStart?.(card)}
            onBlur={() => onHoverEnd?.()}
          >
            <input type="checkbox" checked={discarded.has(i)} onChange={() => toggleCard(i)} />
            <span className={styles.mulliganCardCost} aria-label={`${card.manaCost ?? 0} mana`}>{card.manaCost ?? 0}</span>
            <span className={styles.mulliganCardName}>{card.name}</span>
            {card.attack != null && card.hp != null && (
              <span className={styles.mulliganCardStats} aria-label={`${card.attack} attack, ${card.hp} health`}>
                {card.attack} / {card.hp}
              </span>
            )}
          </label>
        ))}
      </fieldset>
      <button className={styles.mulliganConfirm} onClick={handleConfirm}>
        Confirm
      </button>
    </div>
  )
}
