import { PayloadAction, createSlice } from "@reduxjs/toolkit";

interface InitialState {
    id: string;
    name: string;
    email: string;
    profileImage: string;
    isPro: boolean;
    isGuest?: boolean;
    freeAiTrials?: number;
    aiCreditsLeft?: number;
    subscriptionStatus : string | null
    status: 'loading' | 'authenticated' | 'unauthenticated'
}
const initialState: InitialState = {
    id: "",
    name: "",
    email: "",
    profileImage: "",
    isPro: false,
    isGuest: false,
    freeAiTrials: 0,
    aiCreditsLeft: 0,
    subscriptionStatus: null,
    status: 'unauthenticated'
}
const userSlice = createSlice({
    name: "user",
    initialState,
    reducers: {
        setUser: (state, action: PayloadAction<InitialState>) => {
            state.id = action.payload.id;
            state.name = action.payload.name;
            state.email = action.payload.email;
            state.profileImage = action.payload.profileImage;
            state.isPro = action.payload.isPro ;
            state.isGuest = action.payload.isGuest ?? false;
            state.freeAiTrials = action.payload.freeAiTrials ?? 0;
            state.aiCreditsLeft = action.payload.aiCreditsLeft ?? 0;
            state.status = action.payload.status || 'authenticated';
            state.subscriptionStatus = action.payload.subscriptionStatus || null
        },
        clearUser: (state) => {
            state.id = "";
            state.name = "";
            state.email = "";
            state.profileImage = "";
            state.isPro = false;
            state.isGuest = false;
            state.freeAiTrials = 0;
            state.aiCreditsLeft = 0;
            state.status ='unauthenticated';
            state.subscriptionStatus = null
        },
        setLoading: (state) => {
            state.status = 'loading';
        },
        updateFreeAiTrials: (state, action: PayloadAction<number>) => {
            state.freeAiTrials = action.payload;
        },
        updateAiCreditsLeft: (state, action: PayloadAction<number>) => {
            state.aiCreditsLeft = action.payload;
        },
    },
})

export const { setUser, clearUser, setLoading, updateFreeAiTrials, updateAiCreditsLeft } = userSlice.actions;
export default userSlice.reducer;