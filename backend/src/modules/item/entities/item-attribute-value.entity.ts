import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { Item } from './item.entity';
import { ItemAttributeDefinition } from './item-attribute-definition.entity';

@Entity('item_attribute_values')
export class ItemAttributeValue extends BaseEntity {
  @Column({ name: 'item_id', type: 'uuid' })
  itemId: string;

  @ManyToOne(() => Item, (item) => item.attributeValues, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'item_id' })
  item: Item;

  @Column({ name: 'attribute_definition_id', type: 'uuid' })
  attributeDefinitionId: string;

  @ManyToOne(() => ItemAttributeDefinition, (def) => def.attributeValues)
  @JoinColumn({ name: 'attribute_definition_id' })
  attributeDefinition: ItemAttributeDefinition;

  // The table stores values in typed columns (text_value / number_value /
  // boolean_value / date_value); there is no `attribute_value` column, so
  // mapping to it made every attribute-value query fail. Existing rows hold
  // their value in text_value.
  @Column({ name: 'text_value', type: 'text', nullable: true })
  attributeValue: string;
}
