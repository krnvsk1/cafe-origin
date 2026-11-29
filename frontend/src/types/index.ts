// src/types/index.ts

// ==================== DISH (Меню) ====================

export interface Dish {
  id: number;
  name: string;
  price: number;
  displayPrice?: number;
  description: string;
  isSpicy: boolean;
  isAvailable: boolean;
  isPromo?: boolean;
  /** Продаётся на вес: цена за 100 г, вес выбирают при заказе */
  isWeighted?: boolean;
  category?: string;          // Раздел меню (Пиццы, Бургеры…)
  badge?: 'hit' | 'new' | 'promo' | 'lean' | null;
  /** Где можно заказать: «Доставка», «Самовывоз», «В зале»; null — везде */
  availableOrderTypes?: string[] | null;
  createdAt: string;
  updatedAt?: string | null;
  images?: DishImage[];
  primaryImage?: string;
  sortOrder?: number;
  addonCategories?: AddonCategory[];
  // Иерархия: parent_id
  parentId?: number | null;
  /** Кухня, куда идёт блюдо; null — как у карточки / кухня по умолчанию */
  kitchenStationId?: number | null;
  isCard?: boolean;
  children?: Dish[];
}

  export interface DishImage {
    id: number;
    dishId: number;
    filePath: string;
    isPrimary: boolean;
    createdAt: string;
  }

  // Для создания (все обязательные поля, без автогенерируемых)
  export interface CreateDishDto {
    name: string;
    price: number;
    description: string;
    isSpicy?: boolean;
    isAvailable?: boolean;
    isPromo?: boolean;
    isWeighted?: boolean;
    parentId?: number | null;
    sortOrder?: number;
    category?: string;
    badge?: 'hit' | 'new' | 'promo' | 'lean' | null;
    /** Пустой массив / null — продаётся везде */
    availableOrderTypes?: string[] | null;
  };

  export interface CartItem extends Dish {
    quantity: number;
    selectedAddons: SelectedAddon[];
    specialInstructions?: string;
    uniqueKey?: string;
    // Выбранный дочерний вариант (если товар — карточка с детьми)
    selectedChild?: Dish;
    /** Вес весового блюда, г (цена варианта в корзине — уже за этот вес) */
    weight?: number;
  }
  
  // Для обновления (все опционально, кроме id)
  export type UpdateDishDto = Partial<CreateDishDto> & { id: number };
  
  // ==================== ORDER (Заказы) ====================
  
  export type OrderStatus = 'Новый' | 'Принят' | 'Готовится' | 'Готов' | 'В пути' | 'Доставлен' | 'Выполнен' | 'Отменён';

  // Оплата: cash — наличными, card — картой при получении, online — онлайн (ЮKassa)
  export type PaymentMethod = 'cash' | 'card' | 'online';
  export type PaymentStatus = 'unpaid' | 'pending' | 'paid' | 'canceled' | 'refunded';

  // Событие по заказу из потока /api/events
  export interface OrderEvent {
    type: 'created' | 'status' | 'updated' | 'deleted';
    orderId: number;
    userId: number | null;
    status: OrderStatus;
    previousStatus: OrderStatus | null;
    occurredAt: string;
  }
  
  export interface OrderItem {
    id: number;
    orderId: number;
    dishId: number;
    name: string;               // Название на момент заказа
    quantity: number;
    price: number;              // Цена на момент заказа (у весового — за его вес)
    /** Вес весового блюда, г */
    weight?: number | null;
    subtotal: number;           // Вычисляемое поле Price * Quantity
    selectedAddons?: OrderItemAddon[];
    /** Счёт стола, если блюдо перенесли в другой счёт (иначе — счёт заказа) */
    checkId?: number | null;
  }
  
  export interface Order {
    id: number;
    userId?: number | null;     // ID пользователя, если авторизован
    customerName: string;
    phone: string;
    address: string;
    total: number;
    status: OrderStatus;
    notes: string | null;       // Может быть null
    createdAt: string;          // ISO date
    completedAt: string | null; // Может быть null
    scheduledFor?: string | null; // Заказ ко времени (ISO, UTC); null — как можно скорее
    paymentMethod?: PaymentMethod;
    paymentStatus?: PaymentStatus;
    paidAt?: string | null;
    deliveryPrice?: number;
    deliveryZoneId?: number | null;
    orderItems?: OrderItem[];   // Связь с элементами заказа (может отсутствовать при обновлении статуса)
    deliveryType?: string;
    discountAmount?: number;
    promoCodeId?: number | null;
    /** Откуда заказ: online — сайт/Telegram, pos — касса, waiter — официант (подача на кухню) */
    source?: string;
    /** Счёт стола, если заказ — подача официанта */
    checkId?: number | null;
    /** Только на экране «Все заказы»: подачи официанта, собранные в один счёт */
    rounds?: Order[];
  }
  
  // Для создания заказа (то, что отправляем на бэкенд)
  export interface CreateOrderDto {
    customerName: string;
    phone: string;
    address: string;
    notes?: string | null;      // опционально
    deliveryType?: string;
    promoCodeId?: number | null;
    pointsDiscountAmount?: number;
    scheduledFor?: string | null;
    paymentMethod?: PaymentMethod;
    latitude?: number;
    longitude?: number;
    items: {
      dishId: number;
      quantity: number;
      name?: string;            // опционально, бэкенд сам подставит
      price?: number;
      /** Вес весового блюда, г */
      weight?: number;
      selectedAddons?: {
        addonId: number;
        quantity: number;
      }[];
    }[];
  }
  
  // Для обновления статуса
  export interface UpdateOrderStatusDto {
    status: OrderStatus;
  }
  
  // ==================== DASHBOARD (если понадобится) ====================
  
  export interface DashboardStats {
    totalOrdersToday: number;
    totalRevenueToday: number;
    popularItems: {
      dishId: number;
      dishName: string;
      quantity: number;
    }[];
    ordersByStatus: {
      status: OrderStatus;
      count: number;
    }[];
  }

  // Статистика заказов с бэкенда (GET /api/orders/stats)
  export interface OrderStats {
    totalOrders: number;
    totalRevenue: number;
    todayOrders: number;
    todayRevenue: number;
    activeOrders: number;
    averageOrderValue: number;
    /** Возвраты гостям за период и сегодня — не в выручке */
    refunds?: number;
    refundsTotal?: number;
    todayRefunds?: number;
    todayRefundsTotal?: number;
  }

  // DTO для обновления заказа (PUT /api/orders/{id})
  export interface UpdateOrderDto {
    status?: OrderStatus;
    total?: number;
    customerName?: string;
    phone?: string;
    address?: string;
    notes?: string | null;
  }
  
  // ==================== HEALTH (проверка API) ====================
  
  export interface HealthStatus {
    status: string;  // на бэке может быть любой формат
    // добавьте поля, которые реально приходят с /health
  }
  
  // ==================== API RESPONSE (если бэкенд оборачивает ответы) ====================
  
  export interface ApiResponse<T> {
    success: boolean;
    data: T;
    message?: string;
    errors?: string[];
  }

  // ==================== ADDONS (Добавки) ====================

  export interface AddonCategory {
    id: number;
    name: string;
    description?: string | null;
    isRequired: boolean;
    minSelections: number;
    maxSelections: number;
    addons: Addon[];
  }

  export interface Addon {
    maxQuantity?: number;
    id: number;
    name: string;
    description?: string | null;
    price: number;
    isAvailable: boolean;
    addonCategoryId: number;  // Добавьте это поле
    displayOrder?: number;
    createdAt?: string;
    updatedAt?: string;
  }

  export interface SelectedAddon {
    addonId: number;
    addonName: string;
    price: number;
    quantity: number;
    categoryId: number;
    categoryName: string;
  }

  export interface OrderItemAddon {
    id: number;
    orderItemId: number;
    addonId: number;
    addonName: string;
    addonCategoryId: number;
    addonCategoryName: string;
    price: number;
    quantity: number;
  }

  // ==================== USERS (Пользователи) ====================

  export type UserRole = string;

  export interface User {
    id: number;
    phone: string;
    firstName?: string | null;
    lastName?: string | null;
    phoneVerified: boolean;
    /** Логин Telegram без @ */
    telegramUsername?: string | null;
    roles: string[];
    /** Разрешения по всем ролям (приходят с профилем) */
    permissions?: string[];
    /** Названия ролей для интерфейса */
    roleTitles?: string[];
    createdAt?: string;
  }

  export interface UserDetail extends User {
    addresses: UserAddress[];
  }

  export interface UserAddress {
    id: number;
    address: string;
    entrance?: string | null;
    floor?: string | null;
    apartment?: string | null;
    comment?: string | null;
    isDefault: boolean;
  }

  export interface AssignRoleDto {
    role: UserRole;
  }

  export interface UsersQueryParams {
    role?: UserRole;
    page?: number;
    pageSize?: number;
  }

  // ==================== PROMO CODES (Промокоды) ====================

  export interface PromoCodeValidation {
    valid: boolean;
    message: string;
    promoCodeId?: number | null;
    code?: string;
    discountType?: string;
    discountValue?: number;
    discountAmount?: number;
  }

  export interface PromoCode {
    id: number;
    code: string;
    discountType: string; // "percent" or "fixed"
    discountValue: number;
    minOrderAmount: number;
    maxDiscountAmount?: number | null;
    maxUses?: number | null;
    currentUses: number;
    validFrom?: string | null;
    validUntil?: string | null;
    isActive: boolean;
    createdBy?: number | null;
    createdAt: string;
  }

  // ==================== LOYALTY POINTS (Баллы) ====================

  export interface PointsBalance {
    balance: number;
  }

  export interface PointsTransaction {
    id: number;
    userId: number;
    type: 'earned' | 'spent' | 'admin_grant' | 'admin_deduct' | 'expired' | 'referral' | 'refund';
    amount: number;
    description?: string | null;
    orderId?: number | null;
    performedBy?: number | null;
    createdAt: string;
  }

  export interface RedeemPointsRequest {
    pointsToRedeem: number;
  }

  export interface RedeemPointsResponse {
    pointsRedeemed: number;
    discountAmount: number;
  }

  export interface AdminGrantPointsRequest {
    userId: number;
    amount: number;
    description: string;
  }
  // ==================== SETTINGS (настройки заведения) ====================

  export interface RestaurantSettings {
    timeZone: string;
    openTime: string;   // HH:mm
    closeTime: string;  // HH:mm
    minLeadMinutes: number;
    maxDaysAhead: number;
    latitude: number;
    longitude: number;
    isOpenNow: boolean;
    onlinePaymentEnabled: boolean;
    serverTimeUtc: string;
    /** Название заведения (задаётся в «Настройке интеграций») */
    brandName: string;
    brandTagline: string | null;
    serviceModes: ServiceModes;
  }

  export interface ServiceModes {
    posEnabled: boolean;
    waiterEnabled: boolean;
    kitchenEnabled: boolean;
  }
