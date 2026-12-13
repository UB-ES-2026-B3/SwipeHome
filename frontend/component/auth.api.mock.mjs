const call = (name) => (...args) => window.qa.call(name, args)

export const login = call('login')
export const registerUser = call('registerUser')
export const sendPasswordReset = call('sendPasswordReset')
export const updateProfile = call('updateProfile')
export const changePassword = call('changePassword')
export const fetchCurrentUser = call('fetchCurrentUser')
export const logout = call('logout')
